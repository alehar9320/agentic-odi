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
from collections.abc import Awaitable, Callable
from typing import Any

import httpx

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
        # ``_request`` owns every retry so the budget is spent once. If the
        # transport retried too, each connection failure would be retried
        # ``retries`` times by httpcore and then ``retries`` more times here,
        # spending ``(retries + 1) ** 2`` attempts instead of ``retries + 1``.
        self.client = httpx.AsyncClient(
            timeout=httpx.Timeout(timeout),
            transport=transport
            if transport is not None
            else httpx.AsyncHTTPTransport(
                retries=0,
                limits=httpx.Limits(
                    max_connections=pool_size,
                    max_keepalive_connections=pool_size,
                ),
            ),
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
        self, method: str, url: str, *, max_bytes: int, **kwargs: Any
    ) -> tuple[int, bytes]:
        """Send one request and return its status and body.

        The body is streamed and abandoned as soon as it exceeds ``max_bytes``,
        so an endpoint that never ends cannot exhaust memory. Retries follow
        the same budget and rules as :meth:`_request`.
        """
        idempotent = method.upper() in IDEMPOTENT_METHODS
        attempt = 0
        while True:
            try:
                request = self.client.build_request(method, url, **kwargs)
                response = await self.client.send(request, stream=True)
            except httpx.TransportError as exc:
                if (
                    not _transport_error_is_replayable(exc, idempotent=idempotent)
                    or attempt >= self.retries
                ):
                    raise
                await self._sleep(_backoff_delay(attempt))
                attempt += 1
                continue
            try:
                if response.status_code in RETRY_STATUSES and attempt < self.retries:
                    delay = _retry_after_seconds(response)
                    await self._sleep(delay if delay is not None else _backoff_delay(attempt))
                    attempt += 1
                    continue
                body = bytearray()
                async for chunk in response.aiter_bytes():
                    body.extend(chunk)
                    if len(body) > max_bytes:
                        raise ValueError(f"response from {url} exceeds {max_bytes} bytes")
                return response.status_code, bytes(body)
            finally:
                await response.aclose()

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
