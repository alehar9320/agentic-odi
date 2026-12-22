"""Replay the first response for a repeated ``Idempotency-Key`` (#1293).

The browser outbox sends each queued write with its record id as the
``Idempotency-Key`` header and retries a record whose acknowledgement was lost
in a crash. Without a server-side check that retry would create a second copy.
This middleware stores the first successful response per key and replays it, so
the retry is a no-op.
"""

from __future__ import annotations

from collections import OrderedDict
from typing import cast

from starlette.middleware.base import BaseHTTPMiddleware, RequestResponseEndpoint
from starlette.requests import Request
from starlette.responses import Response, StreamingResponse

#: Only writes carry intent worth replaying; reads are cheap and side-effect free.
_MUTATING = frozenset({"POST", "PATCH", "DELETE"})
_DEFAULT_MAX_ENTRIES = 512
_DROP_HEADERS = frozenset({"content-length", "transfer-encoding"})


class IdempotencyMiddleware(BaseHTTPMiddleware):
    """Replay a stored response when the same key is sent again.

    The cache is in memory and bounded: a local sidecar serves one person for
    the life of a process, which is exactly the window a retry happens in.
    A 5xx is never cached — it is a retryable failure, not an outcome.
    """

    def __init__(self, app, max_entries: int = _DEFAULT_MAX_ENTRIES) -> None:  # type: ignore[no-untyped-def]
        super().__init__(app)
        self._max_entries = max_entries
        self._responses: OrderedDict[tuple[str, str], tuple[int, bytes, dict[str, str]]] = (
            OrderedDict()
        )

    async def dispatch(self, request: Request, call_next: RequestResponseEndpoint) -> Response:
        key = request.headers.get("Idempotency-Key")
        if not key or request.method not in _MUTATING:
            return await call_next(request)

        cache_key = (request.method, key)
        cached = self._responses.get(cache_key)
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
        if response.status_code < 500:
            self._responses[cache_key] = (response.status_code, body, headers)
            while len(self._responses) > self._max_entries:
                self._responses.popitem(last=False)
        return Response(content=body, status_code=response.status_code, headers=headers)
