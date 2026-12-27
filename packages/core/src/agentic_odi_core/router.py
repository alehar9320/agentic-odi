"""Model Router module.

Provides multi-tier routing (Deterministic, Local LLM, Remote LLM) with
automatic fallback and user settings support.

Tier 0 — ``deterministic``: the honest rule-based responder. Always available.
Never fabricates numbers, scores, or customer names.
Tier 1 — ``local``: an OpenAI-compatible client for a locally-run model server.
Available if and only if the endpoint answers (real probe, TTL-cached).
Tier 2 — ``remote``: the configured OpenAI-compatible cloud endpoint.
"""

from __future__ import annotations

import asyncio
import socket
import time
from collections.abc import AsyncIterator, Callable
from enum import Enum
from typing import TYPE_CHECKING
from urllib.parse import urlparse

from agentic_odi_core.steve_jobs import generate_steve_jobs_response

if TYPE_CHECKING:
    from agentic_odi_core.providers import ModelResolution


class ModelTier(str, Enum):
    """Model execution tiers."""

    DETERMINISTIC = "deterministic"  # Tier 0: honest rule-based responder, always on
    LOCAL_LLM = "local"  # Tier 1: OpenAI-compatible client for a local model server
    REMOTE_LLM = "remote"  # Tier 2: configured cloud LLM backend


class RoutingMode(str, Enum):
    """Routing modes for model selection."""

    AUTO = "auto"  # Auto-select smartest available tier, transparent fallback
    FORCE_DETERMINISTIC = "deterministic"  # Force Tier 0
    FORCE_LOCAL = "local"  # Force Tier 1
    FORCE_REMOTE = "remote"  # Force Tier 2


class LocalOpenAIEngine:
    """Honest OpenAI-compatible client for a locally-run model server.

    This is a *client*, not a bundled engine: the Studio does not ship a model.
    The engine is available if and only if the configured local endpoint answers.
    """

    def __init__(
        self,
        base_url: str = "http://localhost:8001/v1",
        api_key: str = "local",
        model_name: str | None = None,
        timeout: float = 2.0,
        ttl_seconds: float = 30.0,
    ) -> None:
        self.base_url = base_url
        self.api_key = api_key
        self.model_name = model_name
        self.timeout = timeout
        self.ttl_seconds = ttl_seconds
        self._cached_available: bool | None = None
        self._cached_at: float | None = None

    def is_available(self) -> bool:
        """Probe the local endpoint with a short timeout.

        Results are cached with a TTL so the probe is not run on every turn.
        Never returns True by default.
        """
        now = time.monotonic()
        if (
            self._cached_available is not None
            and self._cached_at is not None
            and self.ttl_seconds > 0
            and now - self._cached_at < self.ttl_seconds
        ):
            return self._cached_available
        available = self._probe()
        self._cached_available = available
        self._cached_at = now
        return available

    def _probe(self) -> bool:
        try:
            parsed = urlparse(self.base_url)
            host = parsed.hostname or "localhost"
            port = parsed.port or (443 if parsed.scheme == "https" else 80)
            with socket.create_connection((host, port), timeout=self.timeout):
                return True
        except (OSError, ValueError):
            return False


class ModelRouter:
    """Intelligent router managing multi-tier execution and seamless fallback."""

    def __init__(
        self,
        mode: RoutingMode = RoutingMode.AUTO,
        local_engine: LocalOpenAIEngine | None = None,
        remote_health_checker: Callable[[], tuple[bool, str]] | None = None,
    ) -> None:
        self.mode = mode
        self.local_engine = local_engine or LocalOpenAIEngine()
        self.remote_health_checker = remote_health_checker

    def resolve_tier(
        self,
        remote_available: bool = False,
        local_available: bool | None = None,
    ) -> ModelTier:
        """Resolve the appropriate tier based on routing mode and availability.

        ``local_available`` defaults to probing the local engine. Forced modes
        return the requested tier even when unavailable — the caller is
        responsible for reporting a forced-mode failure rather than silently
        falling back.
        """
        if local_available is None:
            local_available = self.local_engine.is_available()

        if self.mode == RoutingMode.FORCE_DETERMINISTIC:
            return ModelTier.DETERMINISTIC
        if self.mode == RoutingMode.FORCE_LOCAL:
            return ModelTier.LOCAL_LLM
        if self.mode == RoutingMode.FORCE_REMOTE:
            return ModelTier.REMOTE_LLM

        # AUTO mode logic: remote > local > deterministic
        if remote_available:
            return ModelTier.REMOTE_LLM
        if local_available:
            return ModelTier.LOCAL_LLM
        return ModelTier.DETERMINISTIC

    def resolve_model(
        self,
        *,
        selection: str = "auto",
        configured_providers: dict[str, bool],
        priority_order: list[str] | None = None,
        local_models: list[str] | None = None,
        local_base_url: str = "http://localhost:8001/v1",
        local_default_model: str = "local-tools-model",
        local_available: bool | None = None,
        custom_provider: dict[str, str] | None = None,
        task_type: str | None = None,
    ) -> ModelResolution:
        """Resolve the active provider/model and explain why it was chosen."""
        from agentic_odi_core.providers import (
            DEFAULT_PROVIDER_PRIORITY,
            ModelResolution,
            get_provider_spec,
            rank_local_models,
        )

        merged_priority: list[str] = []
        for pid in list(priority_order or []) + list(DEFAULT_PROVIDER_PRIORITY):
            if pid not in merged_priority:
                merged_priority.append(pid)

        custom_base_url = (custom_provider or {}).get("base_url", "").strip()
        custom_model = (custom_provider or {}).get("model", "").strip()
        custom_label = (custom_provider or {}).get("label", "").strip() or "Custom"
        custom_ready = bool(custom_base_url and custom_model)

        if local_available is None:
            if local_base_url.rstrip("/") == self.local_engine.base_url.rstrip("/"):
                local_available = self.local_engine.is_available()
            else:
                local_available = LocalOpenAIEngine(
                    base_url=local_base_url,
                    timeout=self.local_engine.timeout,
                    ttl_seconds=self.local_engine.ttl_seconds,
                ).is_available()

        has_reported_local = bool(local_models and any(m.strip() for m in local_models))
        ranked_local: str | None = None
        rank_reason = ""
        if local_available:
            if has_reported_local:
                ranked_local, rank_reason = rank_local_models(
                    local_models or [], configured_model=local_default_model
                )
                local_chat_usable = ranked_local is not None
            else:
                ranked_local = local_default_model
                rank_reason = f"Using {local_default_model} locally."
                local_chat_usable = True
        else:
            local_chat_usable = False

        has_cloud_configured = any(
            pid not in {"local", "deterministic"}
            and ((pid == "custom" and custom_ready) or configured_providers.get(pid, False))
            for pid in merged_priority
        )

        candidates: list[str] = [
            pid
            for pid in merged_priority
            if (pid == "custom" and custom_ready)
            or (pid == "local" and local_chat_usable)
            or (pid not in {"custom", "local"} and configured_providers.get(pid, False))
        ]

        fallback_note = ""
        normalized = (selection or "auto").strip()
        if normalized and normalized.lower() != "auto" and ":" in normalized:
            req_provider, req_model = normalized.split(":", 1)
            req_provider = req_provider.strip()
            req_model = req_model.strip()

            spec = get_provider_spec(req_provider)
            if spec is not None and configured_providers.get(req_provider, False):
                return ModelResolution(
                    mode="manual",
                    tier=ModelTier.REMOTE_LLM,
                    provider_id=spec.id,
                    provider_label=spec.label,
                    model=req_model or spec.default_model,
                    base_url=spec.base_url,
                    is_local=False,
                    reason=f"Manually selected {req_model or spec.default_model} on {spec.label}.",
                    task_type=task_type,
                    priority_order=merged_priority,
                    candidates_considered=candidates,
                )
            if req_provider == "custom" and custom_ready:
                return ModelResolution(
                    mode="manual",
                    tier=ModelTier.REMOTE_LLM,
                    provider_id="custom",
                    provider_label=custom_label,
                    model=req_model or custom_model,
                    base_url=custom_base_url,
                    is_local=False,
                    reason=f"Manually selected {req_model or custom_model} on {custom_label}.",
                    task_type=task_type,
                    priority_order=merged_priority,
                    candidates_considered=candidates,
                )
            if req_provider == "local" and local_chat_usable:
                chosen_local = req_model or ranked_local or local_default_model
                return ModelResolution(
                    mode="manual",
                    tier=ModelTier.LOCAL_LLM,
                    provider_id="local",
                    provider_label="Local",
                    model=chosen_local,
                    base_url=local_base_url,
                    is_local=True,
                    reason=f"Manually selected local model {chosen_local}.",
                    task_type=task_type,
                    priority_order=merged_priority,
                    candidates_considered=candidates,
                )
            fallback_note = f"Requested {normalized} is unavailable; fell back to Auto. "

        for index, pid in enumerate(merged_priority, start=1):
            spec = get_provider_spec(pid)
            if spec is not None and configured_providers.get(pid, False):
                return ModelResolution(
                    mode="auto",
                    tier=ModelTier.REMOTE_LLM,
                    provider_id=spec.id,
                    provider_label=spec.label,
                    model=spec.default_model,
                    base_url=spec.base_url,
                    is_local=False,
                    reason=(
                        f"{fallback_note}Using {spec.label} ({spec.default_model}) "
                        f"as priority #{index} configured provider."
                    ),
                    task_type=task_type,
                    priority_order=merged_priority,
                    candidates_considered=candidates,
                )
            if pid == "custom" and custom_ready:
                return ModelResolution(
                    mode="auto",
                    tier=ModelTier.REMOTE_LLM,
                    provider_id="custom",
                    provider_label=custom_label,
                    model=custom_model,
                    base_url=custom_base_url,
                    is_local=False,
                    reason=(
                        f"{fallback_note}Using {custom_label} ({custom_model}) "
                        f"as priority #{index} configured endpoint."
                    ),
                    task_type=task_type,
                    priority_order=merged_priority,
                    candidates_considered=candidates,
                )
            if pid == "local" and local_chat_usable:
                chosen = ranked_local or local_default_model
                prefix = (
                    f"Using Local as priority #{index} (ahead of configured cloud providers)"
                    if has_cloud_configured
                    else "No cloud API key is configured"
                )
                rank_detail = (
                    rank_reason[0].lower() + rank_reason[1:]
                    if rank_reason
                    else f"using {chosen} locally."
                )
                return ModelResolution(
                    mode="auto",
                    tier=ModelTier.LOCAL_LLM,
                    provider_id="local",
                    provider_label="Local",
                    model=chosen,
                    base_url=local_base_url,
                    is_local=True,
                    reason=f"{fallback_note}{prefix}; {rank_detail}",
                    task_type=task_type,
                    priority_order=merged_priority,
                    candidates_considered=candidates,
                )

        local_note = (
            rank_reason
            if local_available and not local_chat_usable and rank_reason
            else "no local model server is reachable"
        )
        return ModelResolution(
            mode="auto",
            tier=ModelTier.DETERMINISTIC,
            provider_id="deterministic",
            provider_label="Deterministic",
            model="deterministic",
            base_url="",
            is_local=False,
            reason=(
                f"{fallback_note}No cloud API key is configured and {local_note.rstrip('.')}; "
                "using the honest deterministic responder."
            ),
            task_type=task_type,
            priority_order=merged_priority,
            candidates_considered=candidates,
        )

    async def generate_fallback_stream(self, prompt: str, tier: ModelTier) -> AsyncIterator[str]:
        """Stream response for deterministic or local fallback tiers.

        The deterministic tier is honest: it never fabricates scores or data.
        """
        text = generate_steve_jobs_response(prompt)
        words = text.split(" ")
        for i, word in enumerate(words):
            chunk = word if i == 0 else " " + word
            yield chunk
            await asyncio.sleep(0.005)
