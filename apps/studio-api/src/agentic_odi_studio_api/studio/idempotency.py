"""Replay the first successful response for a repeated ``Idempotency-Key`` (#1293).

The browser outbox sends each queued write with its record id as the
``Idempotency-Key`` header and retries a record whose acknowledgement was lost
in a crash or sidecar restart. Without a server-side check that retry would
create a second copy. This middleware serializes concurrent requests sharing
a key and persists the first 2xx response per ``(method, path, key)``, so a
retry replays the original response instead of writing again.
"""

from __future__ import annotations

import asyncio
from collections import OrderedDict
from typing import Protocol, cast

from starlette.middleware.base import BaseHTTPMiddleware, RequestResponseEndpoint
from starlette.requests import Request
from starlette.responses import Response, StreamingResponse

#: Only writes carry intent worth replaying; reads are cheap and side-effect free.
_MUTATING = frozenset({"POST", "PATCH", "DELETE"})
_DEFAULT_MAX_ENTRIES = 512
_DROP_HEADERS = frozenset({"content-length", "transfer-encoding"})

Receipt = tuple[int, bytes, dict[str, str]]
_CacheKey = tuple[str, str, str]


class IdempotencyStore(Protocol):
    """Persistence contract for idempotency receipts."""

    def get_idempotency_receipt(self, method: str, path: str, key: str) -> Receipt | None: ...

    def put_idempotency_receipt(
        self,
        method: str,
        path: str,
        key: str,
        status_code: int,
        body: bytes,
        headers: dict[str, str],
    ) -> None: ...


class _MemoryIdempotencyStore:
    """Bounded in-memory fallback when no durable store is wired (e.g. unit tests)."""

    def __init__(self, max_entries: int = _DEFAULT_MAX_ENTRIES) -> None:
        self._max_entries = max_entries
        self._responses: OrderedDict[_CacheKey, Receipt] = OrderedDict()

    def get_idempotency_receipt(self, method: str, path: str, key: str) -> Receipt | None:
        return self._responses.get((method, path, key))

    def put_idempotency_receipt(
        self,
        method: str,
        path: str,
        key: str,
        status_code: int,
        body: bytes,
        headers: dict[str, str],
    ) -> None:
        cache_key = (method, path, key)
        if cache_key in self._responses:
            return
        self._responses[cache_key] = (status_code, body, headers)
        while len(self._responses) > self._max_entries:
            self._responses.popitem(last=False)


class IdempotencyMiddleware(BaseHTTPMiddleware):
    """Replay a stored 2xx response when the same key is sent again.

    Concurrent requests with the same ``(method, path, Idempotency-Key)``
    serialize behind a per-key lock so the second awaits the first instead of
    both racing into the router. Only 2xx responses are recorded; 4xx and 5xx
    outcomes stay retryable once the underlying state changes.
    """

    def __init__(
        self,
        app,  # type: ignore[no-untyped-def]
        max_entries: int = _DEFAULT_MAX_ENTRIES,
        store: IdempotencyStore | None = None,
    ) -> None:
        super().__init__(app)
        self._store: IdempotencyStore = (
            store if store is not None else _MemoryIdempotencyStore(max_entries=max_entries)
        )
        self._durable = store is not None
        self._in_flight: dict[_CacheKey, list[object]] = {}

    async def _get_receipt(self, method: str, path: str, key: str) -> Receipt | None:
        if self._durable:
            return await asyncio.to_thread(self._store.get_idempotency_receipt, method, path, key)
        return self._store.get_idempotency_receipt(method, path, key)

    async def _put_receipt(
        self,
        method: str,
        path: str,
        key: str,
        status_code: int,
        body: bytes,
        headers: dict[str, str],
    ) -> None:
        if self._durable:
            await asyncio.to_thread(
                self._store.put_idempotency_receipt, method, path, key, status_code, body, headers
            )
            return
        self._store.put_idempotency_receipt(method, path, key, status_code, body, headers)

    async def dispatch(self, request: Request, call_next: RequestResponseEndpoint) -> Response:
        key = request.headers.get("Idempotency-Key")
        if not key or request.method not in _MUTATING:
            return await call_next(request)

        path = request.url.path
        cache_key: _CacheKey = (request.method, path, key)
        slot = self._in_flight.get(cache_key)
        if slot is None:
            slot = [asyncio.Lock(), 0]
            self._in_flight[cache_key] = slot
        lock = cast(asyncio.Lock, slot[0])
        slot[1] = cast(int, slot[1]) + 1
        try:
            async with lock:
                cached = await self._get_receipt(request.method, path, key)
                if cached is not None:
                    status, body, headers = cached
                    return Response(content=body, status_code=status, headers=headers)

                response = await call_next(request)
                # ``call_next`` always returns a streaming response, but Starlette types
                # it as the base ``Response``, which has no ``body_iterator``.
                stream = cast(StreamingResponse, response)
                chunks: list[bytes] = []
                async for chunk in stream.body_iterator:
                    chunks.append(chunk.encode() if isinstance(chunk, str) else bytes(chunk))
                body = b"".join(chunks)
                headers = {
                    name: value
                    for name, value in response.headers.items()
                    if name.lower() not in _DROP_HEADERS
                }
                if 200 <= response.status_code < 300:
                    await self._put_receipt(
                        request.method, path, key, response.status_code, body, headers
                    )
                return Response(content=body, status_code=response.status_code, headers=headers)
        finally:
            remaining = cast(int, slot[1]) - 1
            slot[1] = remaining
            if remaining == 0:
                self._in_flight.pop(cache_key, None)
