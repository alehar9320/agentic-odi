"""External connectors for Agentic ODI."""

import json
import logging
import sys

from agentic_odi_connectors.catalog import (
    AREA_LABELS,
    PRESETS,
    ConnectorPreset,
    UnknownAreaError,
    UnknownPresetError,
    connector_config_from_preset,
    get_preset,
    list_presets,
)
from agentic_odi_connectors.factory import build_connector, known_kinds, register_kind
from agentic_odi_connectors.http import (
    ConnectorHTTPClient,
    new_http_client,
    new_sync_http_client,
)
from agentic_odi_connectors.mapping import (
    EvidenceDraft,
    drafts_from_batch,
    validate_evidence_draft,
)
from agentic_odi_connectors.marketplace import (
    MarketplaceCache,
    MarketplaceListing,
    MarketplaceService,
    connector_config_from_listing,
    env_vars_in_listing,
    listing_from_preset,
    listing_from_registry_record,
)
from agentic_odi_connectors.models import (
    ConfigurationError,
    ConnectorConfig,
    HealthStatus,
    IngestBatch,
    IngestRecord,
    LinkPreviewData,
    McpConnectorSettings,
    RateLimitExceededError,
    RestConnectorSettings,
)
from agentic_odi_connectors.paths import config_path
from agentic_odi_connectors.protocol import Connector
from agentic_odi_connectors.rate_limit import DEFAULT_INGEST_RATE, RateLimiter
from agentic_odi_connectors.registry import (
    ConnectorNotFoundError,
    ConnectorRegistry,
    DuplicateConnectorError,
    UnknownConnectorKindError,
)
from agentic_odi_connectors.rest.connector import clear_health_cache
from agentic_odi_connectors.sink import IngestSink, get_default_sink

KNOWN_KINDS = {"in_memory", "rest", "mcp"}

REQUIRED_KEYS = ("kind", "health_url", "ingest_endpoint")

log = logging.getLogger(__name__)


def validate_connector_config(config: dict) -> dict:
    """Validate a connector preset config dict.

    Checks that required keys are present, kind is a registered kind,
    health_url is an HTTP(S) URL, and ingest_endpoint is non-empty.
    Returns the config unchanged on success; raises ConfigurationError
    with the list of bad keys on failure.
    """
    if not isinstance(config, dict):
        raise ConfigurationError(list(REQUIRED_KEYS))
    bad: list[str] = []
    for key in REQUIRED_KEYS:
        if key not in config or config[key] in (None, ""):
            bad.append(key)
    kind = config.get("kind")
    if "kind" in config and (not isinstance(kind, str) or kind not in KNOWN_KINDS):
        bad.append("kind")
    health_url = config.get("health_url")
    if (
        "health_url" in config
        and health_url not in (None, "")
        and not (
            isinstance(health_url, str) and health_url.lower().startswith(("http://", "https://"))
        )
    ):
        bad.append("health_url")
    if bad:
        raise ConfigurationError(bad)
    return config


def _load_and_validate_presets() -> None:
    """Read connectors.json and validate every preset at import time.

    Exits the process with code 1 if any preset is invalid.
    """
    path = config_path()
    if not path.exists():
        return
    try:
        with path.open(encoding="utf-8") as handle:
            payload = json.load(handle)
    except (OSError, ValueError) as exc:
        log.warning("could not read connectors config: %s", exc)
        sys.exit(1)
    presets = payload.get("connectors", [])
    if not isinstance(presets, list):
        log.warning("connectors config must contain a 'connectors' list")
        sys.exit(1)
    bad_presets = []
    for preset in presets:
        try:
            validate_connector_config(preset)
        except ConfigurationError as exc:
            bad_presets.append((preset, exc.keys))
    if bad_presets:
        for preset, keys in bad_presets:
            name = preset.get("name", "unnamed") if isinstance(preset, dict) else "unnamed"
            log.warning(
                "invalid connector preset %s: %s",
                name,
                ", ".join(keys),
            )
        sys.exit(1)


_load_and_validate_presets()

__all__ = [
    "AREA_LABELS",
    "ConfigurationError",
    "DEFAULT_INGEST_RATE",
    "PRESETS",
    "KNOWN_KINDS",
    "REQUIRED_KEYS",
    "validate_connector_config",
    "Connector",
    "ConnectorConfig",
    "ConnectorHTTPClient",
    "ConnectorNotFoundError",
    "ConnectorPreset",
    "ConnectorRegistry",
    "DuplicateConnectorError",
    "EvidenceDraft",
    "HealthStatus",
    "IngestBatch",
    "IngestRecord",
    "IngestSink",
    "LinkPreviewData",
    "MarketplaceCache",
    "MarketplaceListing",
    "MarketplaceService",
    "McpConnectorSettings",
    "PRESETS",
    "RateLimitExceededError",
    "RateLimiter",
    "RestConnectorSettings",
    "UnknownAreaError",
    "UnknownConnectorKindError",
    "UnknownPresetError",
    "build_connector",
    "clear_health_cache",
    "config_path",
    "connector_config_from_listing",
    "connector_config_from_preset",
    "drafts_from_batch",
    "env_vars_in_listing",
    "new_http_client",
    "new_sync_http_client",
    "get_default_sink",
    "get_preset",
    "known_kinds",
    "list_presets",
    "listing_from_preset",
    "listing_from_registry_record",
    "register_kind",
    "validate_evidence_draft",
]
