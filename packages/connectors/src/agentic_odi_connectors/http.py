"""Shared HTTP client for connector traffic.

Connector ingests can fan out to many REST endpoints at once, so the client
carries a configured connection pool, timeout, and retry budget instead of
inheriting httpx defaults that may be too small for concurrent ingest or too
large for a constrained deployment.

``new_http_client()`` is a factory, not a singleton: every call builds a new
client, and the caller owns its lifetime. Use it as an async context manager
so the pool is closed when the ingest run ends::

    async with new_http_client() as client:
        ...

A client left unclosed leaks its connection pool, so a loop that calls the
factory per record without closing opens one pool per record. There is no
process-wide client and nothing closes a client the caller forgot.
"""

from __future__ import annotations

import asyncio
import math
import os
import random
import urllib.request
import zlib
from collections.abc import Awaitable, Callable
from typing import Any

import httpx

from agentic_odi_connectors.models import validate_http_url

DEFAULT_POOL_SIZE = 10
DEFAULT_TIMEOUT = 30.0
DEFAULT_RETRIES = 3

POOL_SIZE_ENV = "AGENTIC_ODI_HTTP_POOL_SIZE"
TIMEOUT_ENV = "AGENTIC_ODI_HTTP_TIMEOUT"
RETRIES_ENV = "AGENTIC_ODI_HTTP_RETRIES"

#: Upstream statuses that mean "come back later", not "your request was wrong".
RETRY_STATUSES = frozenset({429, 502, 503, 504})
BACKOFF_BASE = 0.25
BACKOFF_CAP = 4.0
MAX_RETRY_AFTER = 10.0

#: Transport failures that happen before any request bytes leave the client.
#: A non-idempotent ``POST`` is replayed only for these: a ``ReadTimeout`` can
#: arrive after the server committed the write, so repeating it would duplicate
#: the record.
PRE_SEND_TRANSPORT_ERRORS = (httpx.ConnectError, httpx.ConnectTimeout)

#: Methods a retry may repeat even after the request was sent.
IDEMPOTENT_METHODS = frozenset({"GET", "HEAD", "OPTIONS", "PUT", "DELETE", "TRACE"})

Sleep = Callable[[float], Awaitable[None]]


def _env_int(name: str, default: int, *, minimum: int) -> int:
    raw = os.environ.get(name)
    if raw is None or not raw.strip():
        return default
    try:
        value = int(raw)
    except ValueError as exc:
        raise ValueError(f"{name} must be an integer >= {minimum}, got {raw!r}") from exc
    if value < minimum:
        raise ValueError(f"{name} must be an integer >= {minimum}, got {value}")
    return value


def _env_float(name: str, default: float, *, minimum: float) -> float:
    raw = os.environ.get(name)
    if raw is None or not raw.strip():
        return default
    try:
        value = float(raw)
    except ValueError as exc:
        raise ValueError(f"{name} must be a number >= {minimum}, got {raw!r}") from exc
    # ``nan`` compares false against every bound, so a plain ``value < minimum``
    # would let it through; negate the comparison to reject it.
    if not value >= minimum:
        raise ValueError(f"{name} must be a number >= {minimum}, got {value}")
    return value


def _retry_after_seconds(response: httpx.Response) -> float | None:
    """The upstream's own pause, when it sent a usable numeric ``Retry-After``."""
    raw = response.headers.get("Retry-After")
    if raw is None:
        return None
    try:
        seconds = float(raw)
    except ValueError:
        # An HTTP-date is legal here but not worth parsing: fall back to backoff.
        return None
    # ``nan`` and ``inf`` parse but are not a pause: ``nan`` compares false
    # against every bound, so ``min`` would hand a NaN delay to ``sleep``.
    if not math.isfinite(seconds) or seconds < 0:
        return None
    return min(seconds, MAX_RETRY_AFTER)


def _backoff_delay(attempt: int) -> float:
    """Exponential backoff with jitter, so retries from a fleet do not align."""
    ceiling = min(BACKOFF_CAP, BACKOFF_BASE * 2**attempt)
    jitter = 0.5 + random.random() / 2  # nosec B311 - jitter, not a secret
    return ceiling * jitter


def _body_is_replayable(value: Any) -> bool:
    """Whether httpx can send ``value`` again after a failed attempt.

    Text, bytes, and concrete containers are reusable. A generator or async
    generator is consumed by the first send, so a retry would transmit an empty
    body instead of the original records.
    """
    if value is None or isinstance(value, (str, bytes, bytearray, dict, list, tuple)):
        return True
    return not (hasattr(value, "__aiter__") or hasattr(value, "__next__"))


def _transport_error_is_replayable(exc: httpx.TransportError, *, idempotent: bool) -> bool:
    """Whether a failed send may be repeated for this request."""
    return idempotent or isinstance(exc, PRE_SEND_TRANSPORT_ERRORS)


#: Headers stripped on cross-origin redirects so credentials never leak to
#: a different origin.
SENSITIVE_REDIRECT_HEADERS = ("authorization", "cookie", "proxy-authorization", "x-api-key")


def _url_origin(url: httpx.URL) -> tuple[str, str, int] | None:
    """(scheme, host, effective port) for http(s) URLs, else ``None``."""
    scheme = url.scheme.lower()
    host = url.host.lower()
    if scheme not in ("http", "https") or not host:
        return None
    port = url.port
    if port is None:
        port = 443 if scheme == "https" else 80
    return (scheme, host, port)


async def _decompress_bounded(
    response: httpx.Response,
    *,
    encoding: str,
    url: str,
    max_bytes: int,
) -> bytes:
    """Decompress a ``gzip`` or ``deflate`` stream without exceeding ``max_bytes``."""
    if encoding == "gzip":
        decompressor = zlib.decompressobj(zlib.MAX_WBITS | 16)
        raw_deflate_fallback = False
    else:
        decompressor = zlib.decompressobj()
        raw_deflate_fallback = True

    body = bytearray()
    first_chunk = True
    async for raw_chunk in response.aiter_raw():
        if not raw_chunk:
            continue
        remaining = (max_bytes + 1) - len(body)
        try:
            decoded = decompressor.decompress(raw_chunk, max_length=remaining)
        except zlib.error as exc:
            if first_chunk and raw_deflate_fallback:
                decompressor = zlib.decompressobj(-zlib.MAX_WBITS)
                try:
                    decoded = decompressor.decompress(raw_chunk, max_length=remaining)
                except zlib.error as inner_exc:
                    raise httpx.DecodingError(str(inner_exc)) from inner_exc
            else:
                raise httpx.DecodingError(str(exc)) from exc
        first_chunk = False
        if len(body) + len(decoded) > max_bytes:
            raise ValueError(f"response from {url} exceeds {max_bytes} bytes")
        body.extend(decoded)

    remaining = (max_bytes + 1) - len(body)
    try:
        flushed = decompressor.flush(remaining)
    except zlib.error as exc:
        raise httpx.DecodingError(str(exc)) from exc
    if len(body) + len(flushed) > max_bytes:
        raise ValueError(f"response from {url} exceeds {max_bytes} bytes")
    body.extend(flushed)
    return bytes(body)


async def _read_bounded_response(response: httpx.Response, *, url: str, max_bytes: int) -> bytes:
    """Read and decode a streamed response while bounding allocated bytes."""
    if max_bytes < 0:
        raise ValueError(f"max_bytes must be non-negative, got {max_bytes}")
    if hasattr(response, "_content"):
        # Eager test responses (e.g. httpx.Response(200, content=...)) already
        # hold decoded bytes in ``_content`` and mark the raw stream consumed.
        content = response._content
        if len(content) > max_bytes:
            raise ValueError(f"response from {url} exceeds {max_bytes} bytes")
        return bytes(content)

    encoding_header = response.headers.get("content-encoding", "")
    encodings = [part.strip().lower() for part in encoding_header.split(",") if part.strip()]
    if not encodings or encodings == ["identity"]:
        body = bytearray()
        async for chunk in response.aiter_raw():
            if len(body) + len(chunk) > max_bytes:
                raise ValueError(f"response from {url} exceeds {max_bytes} bytes")
            body.extend(chunk)
        return bytes(body)
    if encodings == ["gzip"]:
        return await _decompress_bounded(response, encoding="gzip", url=url, max_bytes=max_bytes)
    if encodings == ["deflate"]:
        return await _decompress_bounded(response, encoding="deflate", url=url, max_bytes=max_bytes)
    raise ValueError(f"unsupported Content-Encoding {encoding_header!r} from {url}")


class ConnectorHTTPClient:
    """An ``httpx.AsyncClient`` with a configured pool, timeout, and retries.

    The instance owns the underlying client: close it with ``aclose()``, or
    enter it with ``async with`` so ``__aexit__`` closes it for you.
    """

    def __init__(
        self,
        *,
        pool_size: int = DEFAULT_POOL_SIZE,
        timeout: float = DEFAULT_TIMEOUT,
        retries: int = DEFAULT_RETRIES,
        sleep: Sleep | None = None,
        transport: httpx.AsyncBaseTransport | None = None,
    ) -> None:
        self.pool_size = pool_size
        self.timeout = timeout
        self.retries = retries
        self._sleep: Sleep = sleep if sleep is not None else asyncio.sleep
        # Leave ``transport=None`` when no test transport is injected so httpx
        # preserves HTTP_PROXY / HTTPS_PROXY environment proxy discovery.
        # ``_request`` / ``read_bytes`` own every retry; httpx's default
        # AsyncHTTPTransport uses ``retries=0`` so attempts are never squared.
        limits = httpx.Limits(
            max_connections=pool_size,
            max_keepalive_connections=pool_size,
        )
        self.client = httpx.AsyncClient(
            timeout=httpx.Timeout(timeout),
            limits=limits,
            transport=transport,
        )

    async def _request(self, method: str, url: str, **kwargs: Any) -> httpx.Response:
        """Send one request, retrying transient upstream failures.

        One budget covers both transient statuses and connection failures. A
        replayable body is retried on a transient status and, for a
        non-idempotent method, only on a failure that happens before the request
        is sent. A streamed body is sent once: httpx cannot rewind a generator,
        so a retry would send an empty body.
        """
        replayable = _body_is_replayable(kwargs.get("content")) and _body_is_replayable(
            kwargs.get("data")
        )
        idempotent = method.upper() in IDEMPOTENT_METHODS
        attempt = 0
        while True:
            try:
                response = await self.client.request(method, url, **kwargs)
            except httpx.TransportError as exc:
                if (
                    not replayable
                    or not _transport_error_is_replayable(exc, idempotent=idempotent)
                    or attempt >= self.retries
                ):
                    raise
                await self._sleep(_backoff_delay(attempt))
                attempt += 1
                continue
            if (
                not replayable
                or response.status_code not in RETRY_STATUSES
                or attempt >= self.retries
            ):
                return response
            delay = _retry_after_seconds(response)
            await self._sleep(delay if delay is not None else _backoff_delay(attempt))
            attempt += 1

    async def get(self, url: str, **kwargs: Any) -> httpx.Response:
        return await self._request("GET", url, **kwargs)

    async def post(self, url: str, **kwargs: Any) -> httpx.Response:
        return await self._request("POST", url, **kwargs)

    async def read_bytes(
        self,
        method: str,
        url: str,
        *,
        max_bytes: int,
        follow_redirects: bool = True,
        **kwargs: Any,
    ) -> tuple[int, bytes]:
        """Send one request and return its status and body.

        The body is streamed and abandoned as soon as it exceeds ``max_bytes``,
        including bounded decompression for ``gzip`` and ``deflate``, so an
        endpoint that never ends or sends a compressed bomb cannot exhaust
        memory. Retries follow the same budget and rules as :meth:`_request`,
        covering eligible transport errors during both header send and body
        iteration. When ``follow_redirects`` is true, HTTP(S) redirects are
        followed with per-hop scheme validation and cross-origin credential
        stripping.
        """
        replayable = _body_is_replayable(kwargs.get("content")) and _body_is_replayable(
            kwargs.get("data")
        )
        validate_http_url(url)
        request = self.client.build_request(method, url, **kwargs)
        validate_http_url(str(request.url))
        attempt = 0
        redirects = 0
        while True:
            idempotent = request.method.upper() in IDEMPOTENT_METHODS
            response: httpx.Response | None = None
            retry_delay: float | None = None
            try:
                response = await self.client.send(request, stream=True)
                if replayable and response.status_code in RETRY_STATUSES and attempt < self.retries:
                    header_delay = _retry_after_seconds(response)
                    retry_delay = (
                        header_delay if header_delay is not None else _backoff_delay(attempt)
                    )
                elif follow_redirects and response.next_request is not None:
                    if not _redirect_allowed(request.method, response.status_code):
                        raise httpx.HTTPStatusError(
                            f"Refusing to follow {response.status_code} redirect for "
                            f"{request.method} request to {request.url}",
                            request=request,
                            response=response,
                        )
                    next_request = response.next_request
                    if redirects >= self.client.max_redirects:
                        raise httpx.TooManyRedirects(
                            "Exceeded maximum allowed redirects.", request=request
                        )
                    validate_http_url(str(next_request.url))
                    if _url_origin(next_request.url) != _url_origin(request.url):
                        for header in SENSITIVE_REDIRECT_HEADERS:
                            next_request.headers.pop(header, None)
                    request = next_request
                    redirects += 1
                    continue
                else:
                    body = await _read_bounded_response(
                        response, url=str(request.url), max_bytes=max_bytes
                    )
                    return response.status_code, body
            except httpx.TransportError as exc:
                if (
                    not replayable
                    or not _transport_error_is_replayable(exc, idempotent=idempotent)
                    or attempt >= self.retries
                ):
                    raise
                retry_delay = _backoff_delay(attempt)
            finally:
                if response is not None:
                    await response.aclose()

            await self._sleep(retry_delay)
            attempt += 1

    async def aclose(self) -> None:
        await self.client.aclose()

    async def __aenter__(self) -> ConnectorHTTPClient:
        return self

    async def __aexit__(self, *exc_info: object) -> None:
        await self.aclose()


def new_http_client() -> ConnectorHTTPClient:
    """Build a new client from the connector HTTP environment variables.

    This is a factory: each call returns a distinct client with its own
    connection pool. The caller owns it and must close it — prefer
    ``async with new_http_client() as client:`` so the pool is released.
    """
    return ConnectorHTTPClient(
        pool_size=_env_int(POOL_SIZE_ENV, DEFAULT_POOL_SIZE, minimum=1),
        timeout=_env_float(TIMEOUT_ENV, DEFAULT_TIMEOUT, minimum=0.001),
        retries=_env_int(RETRIES_ENV, DEFAULT_RETRIES, minimum=0),
    )


def _redirect_allowed(method: str, status: int) -> bool:
    """Whether ``urllib`` would have followed this method/status redirect."""
    upper = method.upper()
    return (status in (301, 302, 303, 307, 308) and upper in ("GET", "HEAD")) or (
        status in (301, 302, 303) and upper == "POST"
    )


def _reject_incompatible_redirect(response: httpx.Response) -> None:
    """Refuse redirects the ``urllib`` fetchers this replaces refused.

    ``urllib`` followed 301/302/303/307/308 for GET/HEAD and 301/302/303
    (as a GET) for POST, and raised for everything else — notably a POST
    answered 307/308, which httpx would otherwise re-send with its body
    intact, possibly to a different host.
    """
    if not response.has_redirect_location:
        return
    if _redirect_allowed(response.request.method, response.status_code):
        return
    raise httpx.HTTPStatusError(
        f"Refusing to follow {response.status_code} redirect for {response.request.method} "
        f"request to {response.request.url}",
        request=response.request,
        response=response,
    )


def _proxy_mounts(retries: int, limits: httpx.Limits) -> dict[str, httpx.BaseTransport]:
    """Per-scheme transports that keep httpx's environment proxy routing.

    Passing an explicit ``transport=`` to ``httpx.Client`` disables its
    ``HTTP_PROXY``/``HTTPS_PROXY``/``ALL_PROXY`` discovery, so instead the
    client is built with no transport (letting httpx mount the proxy and
    ``NO_PROXY`` routes itself) and these mounts override the per-scheme
    transports with ones carrying the configured limits/retries. The
    ``all://`` mount is the direct-connection fallback when no ``ALL_PROXY``
    is set.
    """
    proxies = urllib.request.getproxies()
    mounts: dict[str, httpx.BaseTransport] = {}
    # ``NO_PROXY=*`` means never proxy (httpx honours it by mounting no
    # proxies at all); only the direct fallback below applies then.
    scheme_names: tuple[str, ...] = (
        ("http", "https", "all")
        if "*" not in {host.strip() for host in proxies.get("no", "").split(",")}
        else ()
    )
    for scheme in scheme_names:
        raw = proxies.get(scheme)
        if raw:
            url = raw if "://" in raw else f"http://{raw}"
            mounts[f"{scheme}://"] = httpx.HTTPTransport(
                proxy=httpx.Proxy(url=url),
                retries=retries,
                limits=limits,
            )
    mounts.setdefault(
        "all://",
        httpx.HTTPTransport(retries=retries, limits=limits),
    )
    return mounts


def new_sync_http_client(*, transport: httpx.BaseTransport | None = None) -> httpx.Client:
    """Build a synchronous client from the same environment variables.

    The sync twin of :func:`new_http_client` for synchronous fetch paths
    (the marketplace fetcher). Same factory contract: the caller owns the client and
    closes it — ``with new_sync_http_client() as client:`` — and
    redirects are followed, as the ``urllib`` fetchers this replaces
    followed them (see :func:`_reject_incompatible_redirect` for the
    cases urllib refused). Environment proxies are preserved via
    per-scheme mounts (see :func:`_proxy_mounts`); a caller-supplied
    ``transport`` replaces them, as httpx intends for test doubles.
    Per-request timeouts still override the configured default at the
    call site.
    """
    pool_size = _env_int(POOL_SIZE_ENV, DEFAULT_POOL_SIZE, minimum=1)
    timeout = _env_float(TIMEOUT_ENV, DEFAULT_TIMEOUT, minimum=0.001)
    retries = _env_int(RETRIES_ENV, DEFAULT_RETRIES, minimum=0)
    limits = httpx.Limits(
        max_connections=pool_size,
        max_keepalive_connections=pool_size,
    )
    event_hooks: dict[str, list[Any]] = {"response": [_reject_incompatible_redirect]}
    if transport is not None:
        return httpx.Client(
            timeout=httpx.Timeout(timeout),
            transport=transport,
            follow_redirects=True,
            event_hooks=event_hooks,
        )
    return httpx.Client(
        timeout=httpx.Timeout(timeout),
        limits=limits,
        mounts=_proxy_mounts(retries, limits),
        follow_redirects=True,
        event_hooks=event_hooks,
    )
