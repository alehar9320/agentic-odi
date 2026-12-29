"""Tests for endpoint probing and LLM health classification."""

from __future__ import annotations

import asyncio
import threading
from types import SimpleNamespace
from typing import Any, cast

import pytest
from agentic_odi_studio_api.studio import probes
from openai import (
    APIConnectionError,
    APIStatusError,
    APITimeoutError,
    AuthenticationError,
    NotFoundError,
    PermissionDeniedError,
    RateLimitError,
)


def test_is_endpoint_reachable_is_false_for_an_unresolvable_endpoint() -> None:
    assert probes.is_endpoint_reachable("http://127.0.0.1:1/mcp", timeout=0.05) is False


def test_is_endpoint_reachable_defaults_the_port_from_the_scheme(monkeypatch) -> None:
    seen: list[tuple[str, int]] = []

    class _Connection:
        def __enter__(self):
            return self

        def __exit__(self, *exc: Any) -> None:
            return None

    def _create_connection(address, timeout):
        seen.append(address)
        return _Connection()

    monkeypatch.setattr(probes.socket, "create_connection", _create_connection)

    assert probes.is_endpoint_reachable("https://example.test/mcp") is True
    assert probes.is_endpoint_reachable("http://example.test/mcp") is True
    assert seen == [("example.test", 443), ("example.test", 80)]


def _record_connections(monkeypatch) -> list[tuple[str, int]]:
    seen: list[tuple[str, int]] = []

    class _Connection:
        def __enter__(self):
            return self

        def __exit__(self, *exc: Any) -> None:
            return None

    def _create_connection(address, timeout):
        seen.append(address)
        return _Connection()

    monkeypatch.setattr(probes.socket, "create_connection", _create_connection)
    return seen


def test_is_endpoint_reachable_never_guesses_a_host(monkeypatch) -> None:
    seen = _record_connections(monkeypatch)

    assert probes.is_endpoint_reachable("http://:8000/mcp") is False
    assert probes.is_endpoint_reachable("localhost:8000/mcp") is False
    assert probes.is_endpoint_reachable("") is False
    assert seen == []


def test_is_endpoint_reachable_is_false_for_an_invalid_port() -> None:
    assert probes.is_endpoint_reachable("http://localhost:99999/mcp", timeout=0.05) is False
    assert probes.is_endpoint_reachable("http://localhost:notaport/mcp", timeout=0.05) is False


def test_classify_llm_error_detects_connection_failures() -> None:
    assert probes.classify_llm_error(RuntimeError("Connection refused"))[0] == "connection_error"
    assert probes.classify_llm_error(RuntimeError("timed out"))[0] == "connection_error"


def test_classify_llm_error_keeps_other_errors_generic() -> None:
    assert probes.classify_llm_error(RuntimeError("bad request")) == ("error", "bad request")


def _status_error(exc_type: type[APIStatusError], status: int) -> Exception:
    """Build an SDK status error without importing httpx, which the SDK owns.

    The SDK only reads ``status_code``, ``headers``, ``request`` and ``text`` off
    the response, so a namespace is enough and keeps the test off an undeclared
    dependency.
    """

    response = SimpleNamespace(
        status_code=status,
        headers={},
        history=None,
        next_request=None,
        request=SimpleNamespace(method="POST", url="http://llm/v1/models", headers={}),
        text='{"error": {"message": "provider text"}}',
    )
    return exc_type("provider text", response=cast(Any, response), body=None)


def _connection_error(exc_type: type[APIConnectionError]) -> Exception:
    request = SimpleNamespace(method="POST", url="http://llm/v1/models", headers={})
    return exc_type(request=cast(Any, request))


@pytest.mark.parametrize(
    ("exc", "reason"),
    [
        (_status_error(AuthenticationError, 401), "auth"),
        (_status_error(PermissionDeniedError, 403), "forbidden"),
        (_status_error(NotFoundError, 404), "model_not_found"),
        (_status_error(RateLimitError, 429), "rate_limited"),
        (_connection_error(APIConnectionError), "connection_error"),
        (_connection_error(APITimeoutError), "connection_error"),
    ],
)
def test_classify_llm_error_reads_the_sdk_exception_type(exc: Exception, reason: str) -> None:
    classified, message = probes.classify_llm_error(exc)

    assert classified == reason
    assert "{" not in message
    assert "provider text" not in message


def test_classify_llm_error_does_not_leak_provider_json() -> None:
    _, message = probes.classify_llm_error(RuntimeError("boom"))

    assert "{" not in message


def test_check_llm_health_reports_offline_without_connecting(monkeypatch) -> None:
    monkeypatch.setattr(probes, "is_endpoint_reachable", lambda url, timeout: False)

    healthy, message = asyncio.run(probes.check_llm_health("http://llm", "key", "model"))

    assert healthy is False
    assert message == probes.OFFLINE_MESSAGE


class _AsyncFakeOpenAI:
    """The async-context-manager protocol the real SDK client implements."""

    async def __aenter__(self):
        return self

    async def __aexit__(self, *exc: Any) -> None:
        return None


def test_check_llm_health_reports_success(monkeypatch) -> None:
    class _Models:
        async def list(self) -> list[Any]:
            return []

    class _FakeOpenAI(_AsyncFakeOpenAI):
        def __init__(self, **kwargs: Any) -> None:
            self.models = _Models()

    monkeypatch.setattr(probes, "is_endpoint_reachable", lambda url, timeout: True)
    monkeypatch.setattr(probes, "AsyncOpenAI", _FakeOpenAI)

    healthy, message = asyncio.run(probes.check_llm_health("http://llm", "key", "model"))

    assert healthy is True
    assert message == "LLM backend is reachable."


def test_check_llm_health_reports_connection_errors(monkeypatch) -> None:
    class _Models:
        async def list(self) -> list[Any]:
            raise RuntimeError("connection refused")

    class _FakeOpenAI(_AsyncFakeOpenAI):
        def __init__(self, **kwargs: Any) -> None:
            self.models = _Models()

    monkeypatch.setattr(probes, "is_endpoint_reachable", lambda url, timeout: True)
    monkeypatch.setattr(probes, "AsyncOpenAI", _FakeOpenAI)

    healthy, message = asyncio.run(probes.check_llm_health("http://llm", "key", "model"))

    assert healthy is False
    assert message == f"connection_error: {probes.OFFLINE_MESSAGE}"


def test_list_models_reports_offline_without_connecting(monkeypatch) -> None:
    monkeypatch.setattr(probes, "is_endpoint_reachable", lambda url, timeout: False)

    models, message = asyncio.run(probes.list_models("http://llm", "key"))

    assert models == []
    assert message == probes.OFFLINE_MESSAGE


def test_list_models_returns_sorted_unique_ids(monkeypatch) -> None:
    class _Model:
        def __init__(self, model_id: str) -> None:
            self.id = model_id

    class _Models:
        async def list(self) -> Any:
            return type("Page", (), {"data": [_Model("b"), _Model("a"), _Model("b"), _Model("")]})()

    class _FakeOpenAI(_AsyncFakeOpenAI):
        def __init__(self, **kwargs: Any) -> None:
            self.models = _Models()

    monkeypatch.setattr(probes, "is_endpoint_reachable", lambda url, timeout: True)
    monkeypatch.setattr(probes, "AsyncOpenAI", _FakeOpenAI)

    models, message = asyncio.run(probes.list_models("http://llm", "key"))

    assert models == ["a", "b"]
    assert message is None


def test_list_models_explains_why_a_provider_cannot_answer(monkeypatch) -> None:
    class _Models:
        async def list(self) -> Any:
            raise RuntimeError("connection refused")

    class _FakeOpenAI(_AsyncFakeOpenAI):
        def __init__(self, **kwargs: Any) -> None:
            self.models = _Models()

    monkeypatch.setattr(probes, "is_endpoint_reachable", lambda url, timeout: True)
    monkeypatch.setattr(probes, "AsyncOpenAI", _FakeOpenAI)

    models, message = asyncio.run(probes.list_models("http://llm", "key"))

    assert models == []
    assert message == f"connection_error: {probes.OFFLINE_MESSAGE}"


def test_list_models_and_health_never_raise_on_an_empty_api_key(monkeypatch) -> None:
    # The real SDK refuses an empty key at construction; the probes' contract
    # is to report that, never raise it through the route or the chat gate.
    monkeypatch.delenv("OPENAI_API_KEY", raising=False)
    monkeypatch.setattr(probes, "is_endpoint_reachable", lambda url, timeout: True)

    models, message = asyncio.run(probes.list_models("http://llm/v1", ""))

    assert models == []
    assert message is not None and message.startswith("auth:")

    healthy, health_message = asyncio.run(probes.check_llm_health("http://llm/v1", "", "model"))

    assert healthy is False
    assert health_message.startswith("auth:")


def test_probe_client_construction_failure_is_reported_not_raised(monkeypatch) -> None:
    class _RaisingOpenAI:
        def __init__(self, **kwargs: Any) -> None:
            raise RuntimeError("boom")

    monkeypatch.setattr(probes, "is_endpoint_reachable", lambda url, timeout: True)
    monkeypatch.setattr(probes, "AsyncOpenAI", _RaisingOpenAI)

    models, message = asyncio.run(probes.list_models("http://llm", "key"))
    healthy, health_message = asyncio.run(probes.check_llm_health("http://llm", "key", "model"))

    assert (models, message) == ([], "error: boom")
    assert (healthy, health_message) == (False, "error: boom")


def test_classify_llm_error_treats_missing_credentials_as_auth() -> None:
    from openai import OpenAIError

    status, _detail = probes.classify_llm_error(
        OpenAIError("Missing credentials. Please pass an `api_key`")
    )

    assert status == "auth"


def test_probe_checked_at_is_wall_clock_not_monotonic(monkeypatch) -> None:
    from datetime import datetime, timezone

    class _Models:
        async def list(self) -> Any:
            return []

    class _FakeOpenAI(_AsyncFakeOpenAI):
        def __init__(self, **kwargs: Any) -> None:
            self.models = _Models()

    monkeypatch.setattr(probes, "is_endpoint_reachable", lambda url, timeout: True)
    monkeypatch.setattr(probes, "AsyncOpenAI", _FakeOpenAI)
    probes.invalidate_probe_cache()

    before = datetime.now(timezone.utc)
    result = asyncio.run(probes.probe_llm_health("http://llm", "key", "model", now=lambda: 12345.6))
    after = datetime.now(timezone.utc)

    checked_at = datetime.fromisoformat(result["checked_at"])
    assert before <= checked_at <= after


def test_probes_close_the_openai_client(monkeypatch) -> None:
    closed: list[bool] = []

    class _Models:
        async def list(self) -> Any:
            return type("Page", (), {"data": []})()

    class _FakeOpenAI(_AsyncFakeOpenAI):
        def __init__(self, **kwargs: Any) -> None:
            self.models = _Models()

        async def __aexit__(self, *exc: Any) -> None:
            closed.append(True)

    monkeypatch.setattr(probes, "is_endpoint_reachable", lambda url, timeout: True)
    monkeypatch.setattr(probes, "AsyncOpenAI", _FakeOpenAI)

    asyncio.run(probes.list_models("http://llm", "key"))
    asyncio.run(probes.check_llm_health("http://llm", "key", "model"))

    assert closed == [True, True]


def test_defaults_read_environment(monkeypatch) -> None:
    monkeypatch.setenv("AGENTIC_ODI_BASE_URL", "http://llm/v1")
    monkeypatch.setenv("AGENTIC_ODI_API_KEY", "secret")
    monkeypatch.setenv("AGENTIC_ODI_MODEL", "model")
    monkeypatch.setenv("AGENTIC_ODI_MCP_URL", "http://mcp")

    assert probes.defaults() == {
        "base_url": "http://llm/v1",
        "api_key": "secret",
        "model_name": "model",
        "mcp_url": "http://mcp",
    }


def test_load_profile_fallback_reads_utf8_non_ascii(monkeypatch, tmp_path) -> None:
    cfg_dir = tmp_path / "agentic-odi"
    cfg_dir.mkdir(parents=True)
    profile_file = cfg_dir / "llm_profile.json"
    profile_file.write_text(
        '{"model": "münchen-7b", "base_url": "http://localhost:8001/v1"}', encoding="utf-8"
    )

    monkeypatch.setenv("XDG_CONFIG_HOME", str(tmp_path))

    loaded = probes._load_profile_fallback()
    assert loaded.get("model") == "münchen-7b"
    assert loaded.get("base_url") == "http://localhost:8001/v1"


def test_load_profile_fallback_reads_the_shared_config_dir(monkeypatch, tmp_path) -> None:
    """The Studio reads the llm_profile.json the CLI writes.

    settings.config_dir() and agentic_odi_cli.paths.config_dir() must agree on
    ``~/.config/agentic-odi`` (XDG unset) so the Studio's fallback finds the
    profile the CLI saved.
    """
    monkeypatch.delenv("XDG_CONFIG_HOME", raising=False)
    monkeypatch.setenv("HOME", str(tmp_path))

    from agentic_odi_cli import paths, profile

    expected = tmp_path / ".config" / "agentic-odi"
    assert probes._profile_file().parent == expected
    assert probes._profile_file().parent == paths.config_dir()

    profile.save_llm_profile(
        profile.LLMProfile(model="shared-model", base_url="http://localhost:8001/v1")
    )

    loaded = probes._load_profile_fallback()
    assert loaded.get("model") == "shared-model"
    assert loaded.get("base_url") == "http://localhost:8001/v1"


def test_probe_llm_health_fingerprints_off_the_event_loop_thread(monkeypatch) -> None:
    main_thread = threading.get_ident()
    fingerprint_threads: list[int] = []

    def _fake_fingerprint(api_key: str) -> str:
        fingerprint_threads.append(threading.get_ident())
        return "fp"

    class _Models:
        async def list(self) -> Any:
            return type("Page", (), {"data": []})()

    class _FakeOpenAI(_AsyncFakeOpenAI):
        def __init__(self, **kwargs: Any) -> None:
            self.models = _Models()

    monkeypatch.setattr(probes, "credential_fingerprint", _fake_fingerprint)
    monkeypatch.setattr(probes, "is_endpoint_reachable", lambda url, timeout: True)
    monkeypatch.setattr(probes, "AsyncOpenAI", _FakeOpenAI)

    asyncio.run(probes.probe_llm_health("http://llm", "key", "model"))

    assert fingerprint_threads
    assert all(t != main_thread for t in fingerprint_threads)


def test_the_profile_fallback_reads_the_one_config_directory(monkeypatch, tmp_path) -> None:
    from pathlib import Path

    from agentic_odi_core import settings

    monkeypatch.setattr(settings.sys, "platform", "linux")
    monkeypatch.delenv("XDG_CONFIG_HOME", raising=False)
    monkeypatch.setenv("HOME", str(tmp_path))
    monkeypatch.setattr(Path, "home", classmethod(lambda cls: tmp_path))

    profile_file = probes._profile_file()

    assert profile_file == Path(tmp_path) / ".config" / "agentic-odi" / "llm_profile.json"
    assert profile_file.parent == settings.config_dir()
