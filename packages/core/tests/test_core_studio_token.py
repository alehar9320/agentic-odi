"""The per-install token path resolves through the profile config directory."""

from __future__ import annotations

from pathlib import Path

import pytest
from agentic_odi_core.paths import sidecar_token_path
from agentic_odi_core.settings import config_dir


def test_token_path_env_override_wins(monkeypatch: pytest.MonkeyPatch, tmp_path: Path) -> None:
    monkeypatch.setenv("AGENTIC_ODI_STUDIO_TOKEN", str(tmp_path / "custom"))
    monkeypatch.setenv("XDG_CONFIG_HOME", str(tmp_path / "xdg"))

    assert sidecar_token_path() == tmp_path / "custom"


def test_token_path_honours_xdg_config_home(
    monkeypatch: pytest.MonkeyPatch, tmp_path: Path
) -> None:
    monkeypatch.delenv("AGENTIC_ODI_STUDIO_TOKEN", raising=False)
    monkeypatch.setenv("XDG_CONFIG_HOME", str(tmp_path))

    assert sidecar_token_path() == tmp_path / "agentic-odi" / "studio-token"
    assert sidecar_token_path() == config_dir() / "studio-token"


def test_token_path_defaults_under_home(monkeypatch: pytest.MonkeyPatch, tmp_path: Path) -> None:
    monkeypatch.delenv("AGENTIC_ODI_STUDIO_TOKEN", raising=False)
    monkeypatch.delenv("XDG_CONFIG_HOME", raising=False)
    monkeypatch.setenv("HOME", str(tmp_path))

    assert sidecar_token_path() == tmp_path / ".config" / "agentic-odi" / "studio-token"
