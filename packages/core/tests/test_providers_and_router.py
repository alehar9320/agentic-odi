"""Tests for the curated provider catalog, local model ranking, and ModelRouter.resolve_model."""

from __future__ import annotations

from agentic_odi_core import (
    BUILTIN_PROVIDERS,
    DEFAULT_PROVIDER_PRIORITY,
    ModelRouter,
    ModelTier,
    RoutingMode,
    rank_local_models,
)


def test_builtin_providers_has_five_popular_providers() -> None:
    ids = [p.id for p in BUILTIN_PROVIDERS]
    assert ids == ["anthropic", "openai", "google", "openrouter", "mistral"]
    for provider in BUILTIN_PROVIDERS:
        assert provider.base_url.startswith("https://")
        assert provider.default_model
        assert any(m.id == provider.default_model for m in provider.models)


def test_auto_prefers_highest_priority_configured_cloud_provider() -> None:
    router = ModelRouter(mode=RoutingMode.AUTO)
    resolution = router.resolve_model(
        selection="auto",
        configured_providers={"anthropic": False, "openai": True, "google": True},
        priority_order=list(DEFAULT_PROVIDER_PRIORITY),
        local_available=True,
        local_models=["qwen2.5:14b"],
    )
    assert resolution.mode == "auto"
    assert resolution.tier == ModelTier.REMOTE_LLM
    assert resolution.provider_id == "openai"
    assert resolution.model == "gpt-5"
    assert resolution.is_local is False
    assert "OpenAI" in resolution.reason


def test_auto_respects_custom_priority_order() -> None:
    router = ModelRouter(mode=RoutingMode.AUTO)
    resolution = router.resolve_model(
        selection="auto",
        configured_providers={"openai": True, "google": True},
        priority_order=["google", "openai", "anthropic"],
        local_available=False,
    )
    assert resolution.provider_id == "google"
    assert resolution.model == "gemini-2.5-pro"
    assert resolution.priority_order[:3] == ["google", "openai", "anthropic"]


def test_auto_falls_back_to_best_local_model_and_skips_embeddings() -> None:
    chosen, reason = rank_local_models(["nomic-embed-text", "llama3.2:3b", "qwen2.5:14b"])
    assert chosen == "qwen2.5:14b"
    assert "qwen2.5:14b" in reason

    router = ModelRouter(mode=RoutingMode.AUTO)
    resolution = router.resolve_model(
        selection="auto",
        configured_providers={},
        local_available=True,
        local_models=["nomic-embed-text", "llama3.2:3b", "qwen2.5:14b"],
    )
    assert resolution.mode == "auto"
    assert resolution.tier == ModelTier.LOCAL_LLM
    assert resolution.provider_id == "local"
    assert resolution.model == "qwen2.5:14b"
    assert resolution.is_local is True
    assert "qwen2.5:14b" in resolution.reason
    assert "no cloud" in resolution.reason.lower()


def test_auto_falls_back_to_deterministic_when_no_cloud_and_local_offline() -> None:
    router = ModelRouter(mode=RoutingMode.AUTO)
    resolution = router.resolve_model(
        selection="auto",
        configured_providers={},
        local_available=False,
        local_models=[],
    )
    assert resolution.mode == "auto"
    assert resolution.tier == ModelTier.DETERMINISTIC
    assert resolution.provider_id == "deterministic"
    assert resolution.is_local is False
    assert "deterministic" in resolution.reason.lower()


def test_manual_selection_uses_requested_provider_and_model() -> None:
    router = ModelRouter(mode=RoutingMode.AUTO)
    resolution = router.resolve_model(
        selection="anthropic:claude-opus-4-1",
        configured_providers={"anthropic": True, "openai": True},
        local_available=True,
    )
    assert resolution.mode == "manual"
    assert resolution.tier == ModelTier.REMOTE_LLM
    assert resolution.provider_id == "anthropic"
    assert resolution.model == "claude-opus-4-1"
    assert resolution.is_local is False


def test_manual_selection_for_unconfigured_provider_falls_back_to_auto_with_reason() -> None:
    router = ModelRouter(mode=RoutingMode.AUTO)
    resolution = router.resolve_model(
        selection="anthropic:claude-sonnet-4-5",
        configured_providers={"anthropic": False, "openai": True},
        local_available=False,
    )
    assert resolution.mode == "auto"
    assert resolution.provider_id == "openai"
    assert "anthropic" in resolution.reason.lower() or "unavailable" in resolution.reason.lower()


def test_task_type_hook_preserved_in_resolution() -> None:
    router = ModelRouter(mode=RoutingMode.AUTO)
    resolution = router.resolve_model(
        selection="auto",
        configured_providers={"openai": True},
        task_type="synthesis",
    )
    assert resolution.task_type == "synthesis"


def test_embedding_only_local_models_are_not_selected_for_chat() -> None:
    chosen, reason = rank_local_models(["nomic-embed-text"])
    assert chosen is None
    assert "embedding" in reason.lower()

    router = ModelRouter(mode=RoutingMode.AUTO)
    resolution = router.resolve_model(
        selection="auto",
        configured_providers={},
        local_available=True,
        local_models=["nomic-embed-text"],
    )
    assert resolution.tier == ModelTier.DETERMINISTIC
    assert resolution.provider_id == "deterministic"
    assert "embedding" in resolution.reason.lower()

    # Continues to configured cloud provider when local only has embeddings
    cloud_res = router.resolve_model(
        selection="auto",
        configured_providers={"openai": True},
        priority_order=["local", "openai"],
        local_available=True,
        local_models=["nomic-embed-text"],
    )
    assert cloud_res.provider_id == "openai"


def test_resolve_model_probes_supplied_local_base_url() -> None:
    import socket

    with socket.socket(socket.AF_INET, socket.SOCK_STREAM) as srv:
        srv.bind(("127.0.0.1", 0))
        srv.listen(1)
        port = srv.getsockname()[1]

        router = ModelRouter(mode=RoutingMode.AUTO)
        resolution = router.resolve_model(
            selection="auto",
            configured_providers={},
            local_base_url=f"http://127.0.0.1:{port}/v1",
            local_models=["qwen2.5:14b"],
        )
        assert resolution.tier == ModelTier.LOCAL_LLM
        assert resolution.base_url == f"http://127.0.0.1:{port}/v1"


def test_priority_local_selection_reason_acknowledges_configured_cloud_keys() -> None:
    router = ModelRouter(mode=RoutingMode.AUTO)
    resolution = router.resolve_model(
        selection="auto",
        configured_providers={"openai": True},
        priority_order=["local", "openai"],
        local_available=True,
        local_models=["qwen2.5:14b"],
    )
    assert resolution.tier == ModelTier.LOCAL_LLM
    assert resolution.provider_id == "local"
    assert "no cloud api key" not in resolution.reason.lower()
    assert "priority #1" in resolution.reason.lower()
