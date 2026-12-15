"""Shared Pydantic models for external connectors and ingest records."""

from __future__ import annotations

import urllib.parse
import uuid
from datetime import datetime, timezone
from typing import Any, Literal

from pydantic import BaseModel, Field, field_validator

#: Only these schemes may be requested. A ``file://`` URL would otherwise let a
#: connector config read local files through the same fetch path.
ALLOWED_URL_SCHEMES = frozenset({"http", "https"})


def validate_http_url(url: str) -> str:
    """Reject any URL whose scheme is not ``http`` or ``https`` or lacks a host."""
    try:
        parts = urllib.parse.urlsplit(url)
    except ValueError as exc:
        raise ValueError(f"invalid URL {url!r}: {exc}") from exc
    scheme = parts.scheme.lower()
    if scheme not in ALLOWED_URL_SCHEMES:
        raise ValueError(
            f"unsupported URL scheme {scheme!r} in {url!r}; "
            f"only {sorted(ALLOWED_URL_SCHEMES)} are allowed"
        )
    if not parts.hostname:
        raise ValueError(f"connector URL {url!r} must include a hostname")
    return url


class ConfigurationError(ValueError):
    """Raised when a connector configuration fails validation.

    Attributes:
        keys: The missing or invalid config keys, used to surface which
            fields need correction at startup.
    """

    def __init__(self, keys: list[str]) -> None:
        self.keys = keys
        joined = ", ".join(keys)
        super().__init__(f"Invalid connector config: {joined}")


class RateLimitExceededError(Exception):
    """Raised when an ingest burst would exceed the configured rate.

    Attributes:
        rate: Configured records per second.
        requested: Number of records the rejected call asked to admit.
    """

    def __init__(self, *, rate: float, requested: int) -> None:
        self.rate = rate
        self.requested = requested
        super().__init__(f"Rate limit exceeded: {rate:g} records/second (requested {requested})")


ItemType = Literal["resource", "tool_result", "catalog"]
McpAuthMode = Literal["none", "oauth"]
EvidenceItemType = Literal["catalog", "resource", "tool_result", "manual", "note"]


class HealthStatus(BaseModel):
    ok: bool
    message: str
    details: dict[str, Any] = Field(default_factory=dict)


class IngestRecord(BaseModel):
    id: str = Field(default_factory=lambda: str(uuid.uuid4()))
    source_name: str
    source_kind: str
    item_type: ItemType
    name: str
    content: str
    raw: dict[str, Any] = Field(default_factory=dict)


class IngestBatch(BaseModel):
    connector_name: str
    records: list[IngestRecord] = Field(default_factory=list)
    errors: list[str] = Field(default_factory=list)


class LinkPreviewData(BaseModel):
    """A single external item's summary, as a connector can describe it.

    Serializes to the keys ``Link.preview`` already holds in core, so a caller
    can store it without a translation layer.
    """

    title: str
    status: str | None = None
    url: str | None = None
    fetched_at: datetime = Field(default_factory=lambda: datetime.now(timezone.utc))


class McpConnectorSettings(BaseModel):
    """Connection details for an MCP server.

    ``url`` and ``headers`` may interpolate environment variables with
    ``${VAR}`` so registry files never hold tokens. ``env_vars`` names the
    variables that must be present before connecting.
    """

    url: str
    tools: list[str] = Field(default_factory=list)
    auth: McpAuthMode = "none"
    headers: dict[str, str] = Field(default_factory=dict)
    env_vars: list[str] = Field(default_factory=list)
    tool_args: dict[str, dict] = Field(
        default_factory=dict,
        description="Per-tool argument overrides passed to call_tool.",
    )


class PaginationSettings(BaseModel):
    """Opt-in paging: where to find the next page, relative to the response."""

    next_path: str = Field(
        ..., description="Dotted path to the next page URL or cursor in the response."
    )


class RestConnectorSettings(BaseModel):
    url: str
    method: Literal["GET", "POST"] = "GET"
    headers: dict[str, str] = Field(default_factory=dict)
    json_body: dict[str, Any] | None = None
    records_key: str | None = None
    timeout: float = 10.0
    item_type: ItemType = "resource"
    pagination: PaginationSettings | None = None

    @field_validator("url")
    @classmethod
    def _require_http_url(cls, value: str) -> str:
        return validate_http_url(value)


class ConnectorConfig(BaseModel):
    name: str
    kind: str
    enabled: bool = True
    settings: dict[str, Any] = Field(default_factory=dict)
