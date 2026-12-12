"""REST and webhook connector kinds.

Both kinds share one HTTP puller: a REST endpoint returns a JSON document, and a
webhook connector posts a configured request (usually to a webhook inbox or a
subscription endpoint) and normalizes the JSON response. The transport is
injectable so tests never touch the network.
"""

from __future__ import annotations

import json
import time
import urllib.parse
import urllib.request
from collections.abc import Callable
from typing import Any

from agentic_odi_connectors.models import (
    HealthStatus,
    IngestBatch,
    IngestRecord,
    LinkPreviewData,
    RestConnectorSettings,
)
from agentic_odi_connectors.paths import cache_path
from agentic_odi_connectors.protocol import Connector

FetchResult = tuple[int, bytes]
Fetcher = Callable[[str, str, dict[str, str], bytes | None, float], FetchResult]

# Health probes are harmless but not free: the studio polls connectors often,
# and two probes within half a minute would report the same system.
HEALTH_CACHE_TTL_SECONDS = 30.0


def _load_health_cache() -> dict[str, Any]:
    try:
        payload = json.loads(cache_path().read_text(encoding="utf-8"))
    except (OSError, ValueError):
        return {}
    return payload if isinstance(payload, dict) else {}


def _save_health_cache(cache: dict[str, Any]) -> None:
    path = cache_path()
    try:
        path.parent.mkdir(parents=True, exist_ok=True)
        path.write_text(json.dumps(cache), encoding="utf-8")
    except OSError:
        # A cache that cannot be written is a missed optimization, not a
        # failed health check.
        return


def clear_health_cache(name: str | None = None) -> None:
    """Forget cached health results, for one connector or all of them."""
    cache = _load_health_cache()
    if name is None:
        cache.clear()
    else:
        cache.pop(name, None)
    _save_health_cache(cache)


def _cached_health(name: str) -> HealthStatus | None:
    entry = _load_health_cache().get(name)
    if not isinstance(entry, dict):
        return None
    checked_at = entry.get("checked_at")
    status = entry.get("status")
    if not isinstance(checked_at, int | float) or not isinstance(status, dict):
        return None
    if time.time() - checked_at > HEALTH_CACHE_TTL_SECONDS:
        return None
    cached = HealthStatus(**status)
    cached.details["cached"] = True
    return cached


def _store_health(name: str, status: HealthStatus) -> None:
    cache = _load_health_cache()
    cache[name] = {"checked_at": time.time(), "status": status.model_dump()}
    _save_health_cache(cache)


# A malformed cursor chain must not become an unbounded crawl.
MAX_PAGES = 100

#: One response fits in memory or the fetch refuses it: an unbounded
#: ``response.read()`` lets a hostile endpoint exhaust the process before
#: JSON parsing ever sees the bytes.
MAX_RESPONSE_BYTES = 10_000_000


def _origin(url: str) -> tuple[str, str, int] | None:
    """The ``(scheme, host, effective port)`` a URL belongs to, or ``None``.

    Only http/https URLs with a hostname qualify, and userinfo disqualifies
    outright: credentials belong in configured headers, and a userinfo
    component is a host-spoofing/confusion vector
    (``https://api.example@attacker.example/``). Malformed URLs (invalid
    IPv6 brackets, out-of-range ports) qualify as no origin.
    """
    try:
        parts = urllib.parse.urlsplit(url)
        port = parts.port
        hostname = parts.hostname
        username = parts.username
        password = parts.password
    except ValueError:
        return None
    scheme = parts.scheme.lower()
    if scheme not in ("http", "https") or not hostname:
        return None
    if username is not None or password is not None:
        return None
    return (scheme, hostname.lower(), port or (443 if scheme == "https" else 80))


def _same_origin(candidate: str, base: str) -> bool:
    """True when ``candidate`` is on the same origin as the configured ``base``."""
    candidate_origin = _origin(candidate)
    return candidate_origin is not None and candidate_origin == _origin(base)


class _SameOriginRedirectHandler(urllib.request.HTTPRedirectHandler):
    """Follow redirects only within the origin that issued the request.

    The stdlib opener copies request headers (including ``Authorization``)
    onto redirect targets, so a cross-origin redirect would hand the
    configured credentials to a server-chosen host. Refusing the redirect
    surfaces as an ``HTTPError`` the callers already fail closed on.
    """

    def redirect_request(
        self,
        req: urllib.request.Request,
        fp: Any,
        code: int,
        msg: str,
        headers: Any,
        newurl: str,
    ) -> urllib.request.Request | None:
        if not _same_origin(newurl, req.full_url):
            return None
        return super().redirect_request(req, fp, code, msg, headers, newurl)


def _default_fetch(
    method: str,
    url: str,
    headers: dict[str, str],
    body: bytes | None,
    timeout: float,
) -> FetchResult:
    # A URL can arrive from a response or a tool argument; only HTTP may be
    # fetched (mirrors marketplace._default_fetcher), never file:// etc.
    if urllib.parse.urlsplit(url).scheme.lower() not in ("http", "https"):
        raise ValueError(f"Refusing to fetch a non-HTTP URL: {url}")
    request = urllib.request.Request(url, data=body, headers=headers, method=method)
    opener = urllib.request.build_opener(_SameOriginRedirectHandler())
    with opener.open(request, timeout=timeout) as response:  # nosec B310
        payload = response.read(MAX_RESPONSE_BYTES + 1)
        if len(payload) > MAX_RESPONSE_BYTES:
            raise ValueError(f"Response from {url} exceeds {MAX_RESPONSE_BYTES} bytes; refusing it")
        return int(response.status), payload


def _lookup(payload: Any, path: str) -> Any:
    current = payload
    for part in path.split("."):
        if not isinstance(current, dict) or part not in current:
            return None
        current = current[part]
    return current


class RestConnector(Connector):
    """Pulls JSON records from an HTTP endpoint into the ingest sink."""

    kind = "rest"

    def __init__(
        self,
        name: str,
        settings: RestConnectorSettings,
        *,
        kind: str | None = None,
        fetcher: Fetcher | None = None,
    ) -> None:
        self.name = name
        self.settings = settings
        self.kind = kind or type(self).kind
        self._fetch = fetcher or _default_fetch

    def _request(self, url: str | None = None) -> FetchResult:
        body = None
        target = url or self.settings.url
        # Configured credentials leave only for the configured origin. Callers
        # already refuse off-origin targets; this keeps the invariant true
        # even if a future caller loads a URL from elsewhere.
        headers = dict(self.settings.headers) if _same_origin(target, self.settings.url) else {}
        if self.settings.json_body is not None:
            body = json.dumps(self.settings.json_body).encode("utf-8")
            headers.setdefault("Content-Type", "application/json")
        return self._fetch(
            self.settings.method,
            target,
            headers,
            body,
            self.settings.timeout,
        )

    def _next_url(self, payload: Any) -> str | None:
        """Resolve the next page the response points at, when paging is on."""
        if self.settings.pagination is None:
            return None
        value = _lookup(payload, self.settings.pagination.next_path)
        if not isinstance(value, str) or not value:
            return None
        try:
            parsed = urllib.parse.urlsplit(value)
        except ValueError:
            # A malformed cursor (e.g. invalid IPv6 brackets) has no origin;
            # stop paging with the records already ingested kept.
            return None
        if parsed.scheme.lower() in ("http", "https") or parsed.netloc:
            candidate = value
        else:
            # A relative cursor (e.g. "/records?page=2") is relative to the
            # configured collection URL, not to the process working directory.
            candidate = urllib.parse.urljoin(self.settings.url, value)
        # The response is the least-trusted party in this exchange: a cursor
        # pointing off the configured origin ends paging instead of sending
        # the configured headers to a server-chosen host.
        return candidate if _same_origin(candidate, self.settings.url) else None

    def _items(self, payload: Any) -> list[Any]:
        if self.settings.records_key:
            extracted = _lookup(payload, self.settings.records_key)
            if isinstance(extracted, list):
                return extracted
        if isinstance(payload, list):
            return payload
        if isinstance(payload, dict):
            for key in ("records", "items", "data"):
                value = payload.get(key)
                if isinstance(value, list):
                    return value
        return [payload]

    def _record(self, item: Any, index: int) -> IngestRecord:
        if isinstance(item, dict):
            name = str(
                item.get("name")
                or item.get("title")
                or item.get("id")
                or f"{self.name}-{index + 1}"
            )
            content = None
            for key in ("content", "text", "description", "body", "summary"):
                if isinstance(item.get(key), str):
                    content = item[key]
                    break
            if content is None:
                content = json.dumps(item, indent=2, default=str)
            raw = item
        elif isinstance(item, str):
            name = f"{self.name}-{index + 1}"
            content = item
            raw = {"value": item}
        else:
            name = f"{self.name}-{index + 1}"
            content = json.dumps(item, default=str)
            raw = {"value": item}
        return IngestRecord(
            source_name=self.name,
            source_kind=self.kind,
            item_type=self.settings.item_type,
            name=name,
            content=content,
            raw=raw,
        )

    async def preview(self, external_id: str) -> LinkPreviewData | None:
        """Describe one external item by id, or return ``None``.

        Sends one request for the item and maps the JSON body onto
        ``LinkPreviewData``. A non-2xx response or a body that is not a JSON
        object returns ``None`` rather than raising.
        """
        url = self._item_url(external_id)
        if url is None:
            return None
        try:
            status, body = self._request(url)
        except Exception:  # noqa: BLE001
            return None
        if not 200 <= status < 300:
            return None
        try:
            payload: Any = json.loads(body.decode("utf-8", errors="replace"))
        except json.JSONDecodeError:
            return None
        if not isinstance(payload, dict):
            return None
        title = payload.get("title") or payload.get("name") or payload.get("id")
        if title is None:
            return None
        status_value = payload.get("status") or payload.get("state")
        return LinkPreviewData(
            title=str(title),
            status=str(status_value) if status_value is not None else None,
            url=self._preview_url(payload),
        )

    def _item_url(self, external_id: str) -> str | None:
        """Resolve the URL for a single item from its external id.

        The id is appended to the base path and percent-encoded; any query
        string on the base URL is preserved. A full URL offered as the id is
        honoured only when it is same-origin with the configured collection
        URL — an off-origin id (which may arrive from an LLM tool argument)
        resolves to ``None`` and is never fetched.
        """
        try:
            parsed = urllib.parse.urlsplit(external_id)
        except ValueError:
            # A malformed URL-like id has no origin; refuse it rather than
            # raising out of ``preview`` (which returns ``None``, never raises).
            return None
        if parsed.scheme.lower() in ("http", "https") and parsed.netloc:
            return external_id if _same_origin(external_id, self.settings.url) else None
        parts = urllib.parse.urlsplit(self.settings.url)
        path = parts.path.rstrip("/")
        path = f"{path}/{urllib.parse.quote(external_id, safe='')}"
        return urllib.parse.urlunsplit(parts._replace(path=path))

    def _preview_url(self, payload: dict[str, Any]) -> str | None:
        for key in ("url", "html_url", "web_url"):
            value = payload.get(key)
            if isinstance(value, str) and value:
                return value
        return None

    async def health(self) -> HealthStatus:
        cached = _cached_health(self.name)
        if cached is not None:
            return cached
        try:
            status, _ = self._request()
        except Exception as exc:  # noqa: BLE001
            result = HealthStatus(ok=False, message=str(exc))
        else:
            ok = 200 <= status < 400
            result = HealthStatus(
                ok=ok,
                message="reachable" if ok else f"HTTP {status}",
                details={"status": status, "url": self.settings.url},
            )
        _store_health(self.name, result)
        return result

    async def ingest(self) -> IngestBatch:
        batch = IngestBatch(connector_name=self.name)
        url: str | None = None
        seen: set[str] = set()
        for _ in range(MAX_PAGES):
            try:
                status, body = self._request(url)
            except Exception as exc:  # noqa: BLE001
                batch.errors.append(str(exc))
                return batch
            if not 200 <= status < 400:
                batch.errors.append(f"HTTP {status} from {url or self.settings.url}")
                return batch
            text = body.decode("utf-8", errors="replace")
            try:
                payload: Any = json.loads(text)
            except json.JSONDecodeError:
                payload = text
            records = self._items(payload)
            for item in records:
                batch.records.append(self._record(item, len(batch.records)))
            next_url = self._next_url(payload)
            if next_url is None or next_url in seen:
                return batch
            seen.add(next_url)
            url = next_url
        batch.errors.append(f"Stopped after {MAX_PAGES} pages; pagination did not terminate.")
        return batch


class WebhookConnector(RestConnector):
    """Posts to a webhook endpoint and ingests the JSON response."""

    kind = "webhook"
