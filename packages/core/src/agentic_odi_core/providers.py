"""Curated model provider catalog, local model ranking, and routing resolution."""

from __future__ import annotations

import re
from dataclasses import dataclass
from typing import Literal

from pydantic import BaseModel, Field

from agentic_odi_core.router import ModelTier


@dataclass(frozen=True)
class CuratedModel:
    """One curated model offered by a built-in provider."""

    id: str
    name: str
    description: str
    is_default: bool = False


@dataclass(frozen=True)
class ProviderSpec:
    """A built-in OpenAI-compatible provider supported by Studio."""

    id: str
    label: str
    base_url: str
    default_model: str
    models: tuple[CuratedModel, ...]
    requires_key: bool = True


BUILTIN_PROVIDERS: tuple[ProviderSpec, ...] = (
    ProviderSpec(
        id="anthropic",
        label="Anthropic",
        base_url="https://api.anthropic.com/v1/",
        default_model="claude-sonnet-4-5",
        models=(
            CuratedModel(
                id="claude-sonnet-4-5",
                name="Claude Sonnet 4.5",
                description="Balanced reasoning and writing",
                is_default=True,
            ),
            CuratedModel(
                id="claude-opus-4-1",
                name="Claude Opus 4.1",
                description="Deepest synthesis and strategy",
            ),
            CuratedModel(
                id="claude-haiku-4-5",
                name="Claude Haiku 4.5",
                description="Fast, lightweight turns",
            ),
        ),
    ),
    ProviderSpec(
        id="openai",
        label="OpenAI",
        base_url="https://api.openai.com/v1",
        default_model="gpt-5",
        models=(
            CuratedModel(
                id="gpt-5",
                name="GPT-5",
                description="Flagship general reasoning",
                is_default=True,
            ),
            CuratedModel(
                id="gpt-5-mini",
                name="GPT-5 Mini",
                description="Fast everyday tasks",
            ),
            CuratedModel(
                id="o3",
                name="o3",
                description="Extended analytical reasoning",
            ),
        ),
    ),
    ProviderSpec(
        id="google",
        label="Google Gemini",
        base_url="https://generativelanguage.googleapis.com/v1beta/openai/",
        default_model="gemini-2.5-pro",
        models=(
            CuratedModel(
                id="gemini-2.5-pro",
                name="Gemini 2.5 Pro",
                description="Long-context synthesis and analysis",
                is_default=True,
            ),
            CuratedModel(
                id="gemini-2.5-flash",
                name="Gemini 2.5 Flash",
                description="Low-latency multimodal turns",
            ),
        ),
    ),
    ProviderSpec(
        id="openrouter",
        label="OpenRouter",
        base_url="https://openrouter.ai/api/v1",
        default_model="openrouter/auto",
        models=(
            CuratedModel(
                id="openrouter/auto",
                name="OpenRouter Auto",
                description="Routes across top hosted models",
                is_default=True,
            ),
            CuratedModel(
                id="anthropic/claude-sonnet-4.5",
                name="Claude Sonnet 4.5 (OpenRouter)",
                description="Anthropic flagship via OpenRouter",
            ),
            CuratedModel(
                id="openai/gpt-5",
                name="GPT-5 (OpenRouter)",
                description="OpenAI flagship via OpenRouter",
            ),
        ),
    ),
    ProviderSpec(
        id="mistral",
        label="Mistral",
        base_url="https://api.mistral.ai/v1",
        default_model="mistral-large-latest",
        models=(
            CuratedModel(
                id="mistral-large-latest",
                name="Mistral Large",
                description="Flagship multilingual reasoning",
                is_default=True,
            ),
            CuratedModel(
                id="codestral-latest",
                name="Codestral",
                description="Code and structured output",
            ),
        ),
    ),
)

_PROVIDER_BY_ID: dict[str, ProviderSpec] = {p.id: p for p in BUILTIN_PROVIDERS}

DEFAULT_PROVIDER_PRIORITY: tuple[str, ...] = (
    "anthropic",
    "openai",
    "google",
    "openrouter",
    "mistral",
    "custom",
    "local",
)


def get_provider_spec(provider_id: str) -> ProviderSpec | None:
    """Return the built-in ProviderSpec for ``provider_id``, or ``None``."""
    return _PROVIDER_BY_ID.get(provider_id)


class ModelResolution(BaseModel):
    """Structured explanation of which model was selected and why."""

    mode: Literal["auto", "manual"]
    tier: ModelTier
    provider_id: str
    provider_label: str
    model: str
    base_url: str
    is_local: bool
    reason: str
    task_type: str | None = None
    priority_order: list[str] = Field(default_factory=list)
    candidates_considered: list[str] = Field(default_factory=list)


_EMBEDDING_MARKERS = ("embed", "rerank", "bge-", "nomic-embed", "mxbai-embed")
_PARAM_SIZE_RE = re.compile(r"(\d+(?:\.\d+)?)\s*b\b", re.IGNORECASE)


def _param_billions(model_id: str) -> float:
    match = _PARAM_SIZE_RE.search(model_id)
    if not match:
        return 0.0
    try:
        return float(match.group(1))
    except ValueError:
        return 0.0


def is_embedding_model(model_id: str) -> bool:
    """Return True when ``model_id`` names an embedding or reranker model."""
    lowered = model_id.lower()
    return any(marker in lowered for marker in _EMBEDDING_MARKERS)


def filter_chat_local_models(models: list[str]) -> list[str]:
    """Return cleaned local model ids excluding embedding/reranker models."""
    cleaned = [m.strip() for m in models if isinstance(m, str) and m.strip()]
    return [m for m in cleaned if not is_embedding_model(m)]


def rank_local_models(
    models: list[str],
    configured_model: str | None = None,
) -> tuple[str | None, str]:
    """Pick the best chat-capable local model and explain why."""
    cleaned = [m.strip() for m in models if isinstance(m, str) and m.strip()]
    if not cleaned:
        return None, "No local models were reported by the local server."

    chat_candidates = [m for m in cleaned if not is_embedding_model(m)]
    if not chat_candidates:
        return (
            None,
            f"Only embedding/reranker local model(s) were found ({', '.join(cleaned)}); none are chat-capable.",
        )

    pool = chat_candidates
    skipped_note = (
        f" (skipped {len(cleaned) - len(chat_candidates)} embedding model(s))"
        if len(chat_candidates) < len(cleaned)
        else ""
    )

    if configured_model and configured_model in pool and configured_model != "local-tools-model":
        return (
            configured_model,
            f"Using configured local model {configured_model}{skipped_note}.",
        )

    ranked = sorted(pool, key=lambda m: (-_param_billions(m), m.lower()))
    chosen = ranked[0]
    size = _param_billions(chosen)
    if size > 0:
        return (
            chosen,
            f"Using {chosen} locally (largest available {size:g}B chat model){skipped_note}.",
        )
    return chosen, f"Using {chosen} locally{skipped_note}."
