import logging
import os
import stat
import sys
from datetime import datetime
from pathlib import Path

import pytest
from agentic_odi_cli import paths, profile


def _isolate(monkeypatch, tmp_path):
    monkeypatch.setenv("XDG_CONFIG_HOME", str(tmp_path / "cfg"))
    monkeypatch.setenv("HOME", str(tmp_path / "home"))
    monkeypatch.delenv("AGENTIC_ODI_BASELINE_FILE", raising=False)


def test_config_dir_uses_xdg_config_home(monkeypatch, tmp_path):
    _isolate(monkeypatch, tmp_path)
    assert profile.config_dir() == tmp_path / "cfg" / "agentic-odi"


def test_config_dir_defaults_to_home(monkeypatch, tmp_path):
    monkeypatch.delenv("XDG_CONFIG_HOME", raising=False)
    monkeypatch.setenv("HOME", str(tmp_path))
    assert profile.config_dir() == tmp_path / ".config" / "agentic-odi"


def test_baseline_file_location(monkeypatch, tmp_path):
    _isolate(monkeypatch, tmp_path)
    assert profile.baseline_file() == tmp_path / "cfg" / "agentic-odi" / "baseline.json"


def test_baseline_file_defaults_to_home(monkeypatch, tmp_path):
    monkeypatch.delenv("XDG_CONFIG_HOME", raising=False)
    monkeypatch.setenv("HOME", str(tmp_path))
    assert profile.baseline_file() == tmp_path / ".config" / "agentic-odi" / "baseline.json"


def test_baseline_exists_returns_false_when_no_file(monkeypatch, tmp_path):
    _isolate(monkeypatch, tmp_path)
    assert not profile.baseline_exists()


def test_save_and_load_baseline(monkeypatch, tmp_path):
    _isolate(monkeypatch, tmp_path)
    b = profile.Baseline(
        schema_version=1, source="url", product_name="Acme", product_url="https://acme.com"
    )
    saved = profile.save_baseline(b)
    assert saved == profile.config_dir() / "baseline.json"
    assert profile.baseline_exists()
    loaded = profile.load_baseline()
    assert loaded is not None
    assert loaded.schema_version == 1
    assert loaded.source == "url"
    assert loaded.product_name == "Acme"
    assert loaded.product_url == "https://acme.com"


def test_load_baseline_migrates_legacy_baseline(monkeypatch, tmp_path):
    """Reading finds a legacy ``~/agentic-odi/baseline.json`` instead of ignoring it.

    The migration runs before the first read so a profile configured with the old
    CLI is still available to commands (and to the setup wizard's defaults).
    """
    monkeypatch.delenv("XDG_CONFIG_HOME", raising=False)
    monkeypatch.setenv("HOME", str(tmp_path))
    monkeypatch.setattr("pathlib.Path.home", lambda: tmp_path)

    legacy = tmp_path / "agentic-odi" / profile.BASELINE_FILE_NAME
    legacy.parent.mkdir(parents=True)
    legacy.write_text('{"product_name": "Legacy"}')

    current = tmp_path / ".config" / "agentic-odi" / profile.BASELINE_FILE_NAME
    assert not current.exists()

    loaded = profile.load_baseline()

    assert loaded is not None
    assert loaded.product_name == "Legacy"
    assert not legacy.exists(), "legacy baseline should have been moved, not copied"
    assert current.exists()


def test_save_baseline_migrates_legacy_baseline(monkeypatch, tmp_path):
    """The legacy ``~/agentic-odi/baseline.json`` is carried into the shared dir.

    On the first save with an empty current location, the legacy baseline is moved
    (not copied) to ``~/.config/agentic-odi/baseline.json`` so a configured
    profile is not silently abandoned. A save never clobbers a newer profile because
    the move only runs when the current location is empty.
    """
    monkeypatch.delenv("XDG_CONFIG_HOME", raising=False)
    monkeypatch.setenv("HOME", str(tmp_path))
    monkeypatch.setattr("pathlib.Path.home", lambda: tmp_path)

    legacy = tmp_path / "agentic-odi" / profile.BASELINE_FILE_NAME
    legacy.parent.mkdir(parents=True)
    legacy.write_text('{"product_name": "Legacy"}')

    current = tmp_path / ".config" / "agentic-odi" / profile.BASELINE_FILE_NAME
    assert not current.exists()

    saved = profile.save_baseline(profile.Baseline(product_name="Next"))

    assert not legacy.exists(), "legacy baseline should have been moved, not left behind"
    assert saved == current
    assert profile.load_baseline().product_name == "Next"


def test_load_baseline_returns_none_without_a_file(monkeypatch, tmp_path):
    _isolate(monkeypatch, tmp_path)

    assert profile.load_baseline() is None


def test_load_baseline_rejects_corrupt_json(monkeypatch, tmp_path):
    _isolate(monkeypatch, tmp_path)
    target = profile.baseline_file()
    target.parent.mkdir(parents=True)
    target.write_text("{not json")

    try:
        profile.load_baseline()
    except profile.ProfileFileError as exc:
        assert "is not valid JSON" in str(exc)
        assert "line" in str(exc)
        assert "column" in str(exc)
        assert str(target) in str(exc)
    else:  # pragma: no cover - corrupt JSON must raise
        raise AssertionError("expected ProfileFileError")


def test_load_baseline_unreadable_file_reports_permission_not_parse(monkeypatch, tmp_path):
    _isolate(monkeypatch, tmp_path)
    target = profile.baseline_file()
    target.parent.mkdir(parents=True)
    target.write_text('{"product_name": "Acme"}')
    if sys.platform != "win32" and os.geteuid() != 0:
        os.chmod(target, 0o000)
    try:
        try:
            profile.load_baseline()
        except profile.ProfileFileError as exc:
            msg = str(exc)
            assert "Could not read" in msg
            assert "parse" not in msg.lower()
            assert str(target) in msg
        else:  # pragma: no cover - unreadable file must raise
            if sys.platform == "win32" or os.geteuid() == 0:
                pytest.skip("Cannot test unreadable file as root or on Windows")
            raise AssertionError("expected ProfileFileError")
    finally:
        if sys.platform != "win32" and os.geteuid() != 0:
            os.chmod(target, 0o644)


def test_an_unreadable_file_names_permissions_not_parsing(monkeypatch, tmp_path):
    if sys.platform == "win32":  # pragma: no cover - chmod does not deny reads on Windows
        pytest.skip("chmod cannot deny reads on Windows")
    _isolate(monkeypatch, tmp_path)
    target = profile.baseline_file()
    target.parent.mkdir(parents=True)
    target.write_text('{"product_name": "Acme"}')
    target.chmod(0o000)

    try:
        profile.load_baseline()
    except profile.ProfileFileError as exc:
        message = str(exc)
        assert "Could not read" in message
        assert str(target) in message
        assert "parse" not in message.lower()
    else:  # pragma: no cover - unreadable file must raise
        if sys.platform == "win32" or os.geteuid() == 0:
            pytest.skip("Cannot test unreadable file as root or on Windows")
        raise AssertionError("expected ProfileFileError")
    finally:
        if sys.platform != "win32" and os.geteuid() != 0:
            target.chmod(0o600)


def test_malformed_json_names_the_line_and_column(monkeypatch, tmp_path):
    _isolate(monkeypatch, tmp_path)
    target = profile.baseline_file()
    target.parent.mkdir(parents=True)
    target.write_text('{"a": 1,}')

    try:
        profile.load_baseline()
    except profile.ProfileFileError as exc:
        message = str(exc)
        assert "line" in message
        assert "column" in message
    else:  # pragma: no cover - malformed JSON must raise
        raise AssertionError("expected ProfileFileError")


def test_the_path_appears_in_both_messages(monkeypatch, tmp_path):
    if sys.platform == "win32":  # pragma: no cover - chmod does not deny reads on Windows
        pytest.skip("chmod cannot deny reads on Windows")
    _isolate(monkeypatch, tmp_path)
    target = profile.baseline_file()
    target.parent.mkdir(parents=True)
    target.write_text("{not json")

    messages = []
    try:
        profile.load_baseline()
    except profile.ProfileFileError as exc:
        messages.append(str(exc))

    target.chmod(0o000)
    try:
        profile.load_baseline()
    except profile.ProfileFileError as exc:
        messages.append(str(exc))
    finally:
        target.chmod(0o600)

    assert len(messages) == 2
    for message in messages:
        assert str(target) in message


def test_profile_file_error_is_a_value_error(monkeypatch, tmp_path):
    _isolate(monkeypatch, tmp_path)
    target = profile.baseline_file()
    target.parent.mkdir(parents=True)
    target.write_text("{not json")

    try:
        profile.load_baseline()
    except ValueError as exc:
        assert isinstance(exc, profile.ProfileFileError)
    else:  # pragma: no cover - malformed JSON must raise
        raise AssertionError("expected ValueError")


def test_unknown_keys_are_ignored():
    b = profile.Baseline.from_dict({"product_name": "Acme", "from_the_future": 1})
    assert b.product_name == "Acme"


def test_unknown_keys_are_named_at_debug(caplog):
    with caplog.at_level(logging.DEBUG):
        profile.Baseline.from_dict({"product_name": "Acme", "from_the_future": 1})
    assert "from_the_future" in caplog.text
    assert "ignoring unknown baseline keys" in caplog.text


def test_no_debug_line_when_nothing_is_dropped(caplog):
    with caplog.at_level(logging.DEBUG):
        profile.Baseline.from_dict({"product_name": "Acme"})
    assert "ignoring unknown baseline keys" not in caplog.text


def test_a_non_dict_mapping_root_is_refused():
    with pytest.raises(TypeError):
        profile.Baseline.from_dict([])


def test_a_baseline_with_no_known_keys_is_refused():
    # Nothing known is a typo or a foreign file, not a newer one: an
    # all-defaults baseline must not load as if it were the person's profile.
    with pytest.raises(ValueError, match="product_nam"):
        profile.Baseline.from_dict({"product_nam": "Acme"})


def test_llm_profile_unknown_keys_are_ignored():
    p = profile.LLMProfile.from_dict({"base_url": "https://example.com", "from_the_future": 1})
    assert p.base_url == "https://example.com"


def test_llm_profile_unknown_keys_are_named_at_debug(caplog):
    with caplog.at_level(logging.DEBUG):
        profile.LLMProfile.from_dict({"base_url": "https://example.com", "from_the_future": 1})
    assert "from_the_future" in caplog.text
    assert "ignoring unknown llm_profile keys" in caplog.text


def test_llm_profile_a_non_dict_mapping_root_is_refused():
    with pytest.raises(TypeError):
        profile.LLMProfile.from_dict([])


def test_llm_profile_with_no_known_keys_is_refused():
    with pytest.raises(ValueError, match="base_urll"):
        profile.LLMProfile.from_dict({"base_urll": "https://example.com"})


def test_load_baseline_with_no_known_keys_is_a_profile_file_error(monkeypatch, tmp_path):
    _isolate(monkeypatch, tmp_path)
    target = profile.baseline_file()
    target.parent.mkdir(parents=True, exist_ok=True)
    target.write_text('{"product_nam": "Acme"}')

    with pytest.raises(profile.ProfileFileError, match="product_nam"):
        profile.load_baseline()


def test_load_baseline_with_non_object_json_is_a_profile_file_error(monkeypatch, tmp_path):
    _isolate(monkeypatch, tmp_path)
    target = profile.baseline_file()
    target.parent.mkdir(parents=True, exist_ok=True)
    target.write_text("[]")

    with pytest.raises(profile.ProfileFileError, match="expected a dict, got list"):
        profile.load_baseline()


def test_load_llm_profile_with_no_known_keys_is_a_profile_file_error(monkeypatch, tmp_path):
    monkeypatch.setenv("XDG_CONFIG_HOME", str(tmp_path))
    target = profile.llm_profile_file()
    target.parent.mkdir(parents=True, exist_ok=True)
    target.write_text('{"base_urll": "https://example.com"}')

    with pytest.raises(profile.ProfileFileError, match="base_urll"):
        profile.load_llm_profile()


def test_from_dict_accepts_known_keys(monkeypatch, tmp_path):
    _isolate(monkeypatch, tmp_path)
    b = profile.Baseline.from_dict({"product_name": "Acme", "schema_version": 1, "source": "url"})
    assert b.product_name == "Acme"
    assert b.schema_version == 1
    assert b.source == "url"
    assert b.inferred is False


def test_save_sets_created_at_when_missing(monkeypatch, tmp_path):
    _isolate(monkeypatch, tmp_path)

    profile.save_baseline(profile.Baseline(product_name="Acme"))
    loaded = profile.load_baseline()

    assert loaded is not None
    assert loaded.created_at is not None
    assert loaded.created_at.endswith("+00:00")


def test_saved_created_at_is_parseable_by_fromisoformat(monkeypatch, tmp_path):
    # isoformat() writes "+00:00", which datetime.fromisoformat parses on
    # every supported Python (3.10 cannot parse a trailing "Z"). Asserting
    # the suffix keeps this red on 3.11+ too, where "Z" also parses.
    _isolate(monkeypatch, tmp_path)

    profile.save_baseline(profile.Baseline(product_name="Acme"))
    loaded = profile.load_baseline()

    assert loaded is not None
    assert loaded.created_at is not None
    assert loaded.created_at.endswith("+00:00")
    parsed = datetime.fromisoformat(loaded.created_at)
    assert parsed.tzinfo is not None


def test_save_preserves_an_explicit_created_at(monkeypatch, tmp_path):
    _isolate(monkeypatch, tmp_path)

    profile.save_baseline(profile.Baseline(created_at="2026-01-01T00:00:00Z"))
    loaded = profile.load_baseline()

    assert loaded is not None
    assert loaded.created_at == "2026-01-01T00:00:00Z"


def test_inferred_survives_a_save_and_load(monkeypatch, tmp_path):
    _isolate(monkeypatch, tmp_path)
    profile.save_baseline(
        profile.Baseline(schema_version=1, source="wizard", product_name="Acme", inferred=True)
    )
    loaded = profile.load_baseline()
    assert loaded is not None
    assert loaded.inferred is True
    assert loaded.schema_version == 1


def test_inferred_defaults_to_false_through_a_save_and_load(monkeypatch, tmp_path):
    _isolate(monkeypatch, tmp_path)
    profile.save_baseline(profile.Baseline(product_name="Acme"))
    loaded = profile.load_baseline()
    assert loaded is not None
    assert loaded.inferred is False


def test_a_baseline_written_before_inferred_existed_still_loads(monkeypatch, tmp_path):
    _isolate(monkeypatch, tmp_path)
    target = profile.baseline_file()
    target.parent.mkdir(parents=True)
    target.write_text('{"schema_version": 1, "product_name": "Acme"}')

    loaded = profile.load_baseline()

    assert loaded is not None
    assert loaded.product_name == "Acme"
    assert loaded.inferred is False
    assert loaded.schema_version == 1


def test_backup_baseline_returns_none_without_a_file(monkeypatch, tmp_path):
    _isolate(monkeypatch, tmp_path)

    assert profile.backup_baseline() is None


def test_backup_baseline_copies_the_current_file(monkeypatch, tmp_path):
    _isolate(monkeypatch, tmp_path)
    profile.save_baseline(profile.Baseline(product_name="Acme"))

    backup = profile.backup_baseline()

    assert backup is not None
    assert backup.exists()
    assert backup.name.startswith("baseline.json.bak-")
    assert backup.read_text() == profile.baseline_file().read_text()


def _make_backups(monkeypatch, tmp_path, stamps: list[str]) -> list[Path]:
    """Write one backup per stamp and return the paths, oldest first."""
    _isolate(monkeypatch, tmp_path)
    profile.save_baseline(profile.Baseline(product_name="Acme"))
    cfg = profile.config_dir()
    cfg.mkdir(parents=True, exist_ok=True)
    paths = []
    for stamp in stamps:
        p = cfg / f"baseline.json.bak-{stamp}"
        p.write_text("{}")
        paths.append(p)
    return paths


def test_prune_keeps_the_newest_n(monkeypatch, tmp_path):
    stamps = [f"2026010{i}T000000Z" for i in range(1, 9)]
    _make_backups(monkeypatch, tmp_path, stamps)

    removed = profile.prune_baseline_backups(keep=3)

    remaining = sorted(p.name for p in profile.config_dir().glob("baseline.json.bak-*"))
    assert len(remaining) == 3
    assert remaining == sorted(f"baseline.json.bak-{s}" for s in stamps[-3:])
    assert sorted(p.name for p in removed) == sorted(f"baseline.json.bak-{s}" for s in stamps[:5])


def test_prune_never_removes_the_new_copy(monkeypatch, tmp_path):
    _isolate(monkeypatch, tmp_path)
    profile.save_baseline(profile.Baseline(product_name="Acme"))

    for i in range(1, 9):
        monkeypatch.setattr(profile, "_backup_timestamp", lambda i=i: f"2026060{i}T000000Z")
        profile.backup_baseline()

    newest = profile.config_dir() / "baseline.json.bak-20260608T000000Z"
    assert newest.exists()
    assert len(list(profile.config_dir().glob("baseline.json.bak-*"))) == (
        profile.BASELINE_BACKUP_KEEP
    )


def test_a_failed_unlink_does_not_raise(monkeypatch, tmp_path):
    stamps = [f"2026010{i}T000000Z" for i in range(1, 9)]
    _make_backups(monkeypatch, tmp_path, stamps)

    def boom(self, *args, **kwargs):
        raise OSError("locked")

    monkeypatch.setattr(Path, "unlink", boom)

    assert profile.prune_baseline_backups(keep=3) == []


def test_keep_zero_is_a_no_op(monkeypatch, tmp_path):
    stamps = [f"2026010{i}T000000Z" for i in range(1, 9)]
    _make_backups(monkeypatch, tmp_path, stamps)

    assert profile.prune_baseline_backups(keep=0) == []
    assert len(list(profile.config_dir().glob("baseline.json.bak-*"))) == 8


# ---------------------------------------------------------------------------
# LLMProfile tests
# ---------------------------------------------------------------------------


def test_llm_profile_round_trips_to_disk(monkeypatch, tmp_path):
    monkeypatch.setenv("XDG_CONFIG_HOME", str(tmp_path))
    p = profile.LLMProfile(
        base_url="http://localhost:8001/v1",
        api_key="secret",
        model="my-model",
        mcp_url="http://localhost:8000/mcp",
        provider_label="Local LLM",
    )
    profile.save_llm_profile(p)
    loaded = profile.load_llm_profile()
    assert loaded is not None
    assert loaded.base_url == p.base_url
    assert loaded.api_key == p.api_key
    assert loaded.model == p.model
    assert loaded.mcp_url == p.mcp_url
    assert loaded.provider_label == p.provider_label
    assert loaded.schema_version == p.schema_version


@pytest.mark.skipif(os.name != "posix", reason="POSIX file modes")
def test_llm_profile_file_is_owner_only(monkeypatch, tmp_path):
    monkeypatch.setenv("XDG_CONFIG_HOME", str(tmp_path))
    p = profile.LLMProfile(
        base_url="http://localhost:8001/v1",
        api_key="secret",
        model="my-model",
        mcp_url="http://localhost:8000/mcp",
    )
    profile.save_llm_profile(p)

    target = tmp_path / "agentic-odi" / "llm_profile.json"
    assert stat.S_IMODE(target.stat().st_mode) == 0o600
    assert stat.S_IMODE(target.parent.stat().st_mode) == 0o700


def test_llm_profile_returns_none_when_missing(monkeypatch, tmp_path):
    monkeypatch.setenv("XDG_CONFIG_HOME", str(tmp_path))
    assert profile.load_llm_profile() is None


def test_llm_profile_handles_corrupt_file(monkeypatch, tmp_path):
    monkeypatch.setenv("XDG_CONFIG_HOME", str(tmp_path))
    target = profile.llm_profile_file()
    target.parent.mkdir(parents=True, exist_ok=True)
    target.write_text("{not valid json")

    try:
        profile.load_llm_profile()
    except profile.ProfileFileError as exc:
        assert "is not valid JSON" in str(exc)
        assert "line" in str(exc)
        assert "column" in str(exc)
        assert str(target) in str(exc)
    else:  # pragma: no cover - corrupt JSON must raise
        raise AssertionError("expected ProfileFileError")


def test_llm_profile_unreadable_file_reports_permission_not_parse(monkeypatch, tmp_path):
    monkeypatch.setenv("XDG_CONFIG_HOME", str(tmp_path))
    target = profile.llm_profile_file()
    target.parent.mkdir(parents=True, exist_ok=True)
    target.write_text('{"model": "test"}')
    if sys.platform != "win32" and os.geteuid() != 0:
        os.chmod(target, 0o000)
    try:
        try:
            profile.load_llm_profile()
        except profile.ProfileFileError as exc:
            msg = str(exc)
            assert "Could not read" in msg
            assert "parse" not in msg.lower()
            assert str(target) in msg
        else:  # pragma: no cover - unreadable file must raise
            if sys.platform == "win32" or os.geteuid() == 0:
                pytest.skip("Cannot test unreadable file as root or on Windows")
            raise AssertionError("expected ProfileFileError")
    finally:
        if sys.platform != "win32" and os.geteuid() != 0:
            os.chmod(target, 0o644)


def test_llm_profile_save_sets_timestamps(monkeypatch, tmp_path):
    monkeypatch.setenv("XDG_CONFIG_HOME", str(tmp_path))
    p = profile.LLMProfile(model="some-model")
    assert p.created_at is None
    assert p.updated_at is None

    profile.save_llm_profile(p)
    loaded = profile.load_llm_profile()

    assert loaded is not None
    assert loaded.created_at is not None
    assert loaded.created_at.endswith("+00:00")
    assert loaded.updated_at is not None
    assert loaded.updated_at.endswith("+00:00")


def test_chat_config_from_env_falls_back_to_profile(monkeypatch, tmp_path):
    # Unset all AGENTIC_ODI env vars so they don't interfere.
    for var in (
        "AGENTIC_ODI_BASE_URL",
        "AGENTIC_ODI_API_KEY",
        "AGENTIC_ODI_MODEL",
        "AGENTIC_ODI_MCP_URL",
    ):
        monkeypatch.delenv(var, raising=False)

    fake_profile = profile.LLMProfile(
        base_url="http://profile-host:9000/v1",
        api_key="profile-key",
        model="profile-model",
        mcp_url="http://profile-mcp:7000/mcp",
    )

    # Patch the function in cli.profile so the lazy import inside from_env picks it up.
    monkeypatch.setattr(profile, "load_llm_profile", lambda: fake_profile)

    from agentic_odi_cli import chat as chat_module

    config = chat_module.ChatConfig.from_env()

    assert config.base_url == "http://profile-host:9000/v1"
    assert config.api_key == "profile-key"
    assert config.model == "profile-model"
    assert config.mcp_url == "http://profile-mcp:7000/mcp"


def test_llm_profile_round_trips_non_ascii(monkeypatch, tmp_path):
    monkeypatch.setenv("XDG_CONFIG_HOME", str(tmp_path))
    profile.save_llm_profile(
        profile.LLMProfile(model="münchen-7b", base_url="http://localhost:8001/v1")
    )
    assert profile.load_llm_profile().model == "münchen-7b"


def test_config_dir_uses_appdata_on_windows(monkeypatch, tmp_path):
    monkeypatch.setattr(paths.sys, "platform", "win32")
    monkeypatch.setenv("APPDATA", str(tmp_path / "roaming"))

    assert profile.config_dir() == tmp_path / "roaming" / "agentic-odi"


def test_config_dir_falls_back_to_appdata_home_on_windows(monkeypatch, tmp_path):
    monkeypatch.setattr(paths.sys, "platform", "win32")
    monkeypatch.delenv("APPDATA", raising=False)
    monkeypatch.setattr(paths.Path, "home", classmethod(lambda cls: tmp_path))

    assert profile.config_dir() == tmp_path / "AppData" / "Roaming" / "agentic-odi"


def test_config_dir_is_absolute_when_home_is_unset(monkeypatch, tmp_path):
    monkeypatch.delenv("XDG_CONFIG_HOME", raising=False)
    monkeypatch.delenv("HOME", raising=False)
    monkeypatch.setattr(paths.Path, "home", classmethod(lambda cls: tmp_path))

    assert profile.config_dir().is_absolute()


# ---------------------------------------------------------------------------
# One config directory: CLI, core settings, and the legacy migration
# ---------------------------------------------------------------------------


def test_profile_and_paths_agree_on_one_config_directory(monkeypatch, tmp_path):
    """The CLI's config directory and paths.config_dir() resolve to one place.

    Guard against the CLI and paths modules diverging again: both must point at
    ``~/.config/agentic-odi`` (or XDG_CONFIG_HOME) so a profile saved from the
    CLI is the profile the Studio finds.
    """
    monkeypatch.delenv("XDG_CONFIG_HOME", raising=False)
    monkeypatch.setenv("HOME", str(tmp_path))
    assert profile.config_dir() == paths.config_dir()


def test_profile_and_paths_agree_with_xdg_config_home(monkeypatch, tmp_path):
    monkeypatch.setenv("XDG_CONFIG_HOME", str(tmp_path / "cfg"))
    assert profile.config_dir() == paths.config_dir() == tmp_path / "cfg" / "agentic-odi"


def test_profile_and_paths_agree_on_windows(monkeypatch, tmp_path):
    monkeypatch.setattr(paths.sys, "platform", "win32")
    monkeypatch.setenv("APPDATA", str(tmp_path / "roaming"))
    assert profile.config_dir() == paths.config_dir() == tmp_path / "roaming" / "agentic-odi"


def test_the_cli_and_core_agree_on_one_config_directory(monkeypatch, tmp_path):
    from agentic_odi_core import settings

    monkeypatch.setattr(settings.sys, "platform", "linux")
    monkeypatch.delenv("XDG_CONFIG_HOME", raising=False)
    monkeypatch.setenv("HOME", str(tmp_path))
    monkeypatch.setattr(paths.Path, "home", classmethod(lambda cls: tmp_path))

    assert profile.config_dir() == settings.config_dir() == tmp_path / ".config" / "agentic-odi"


def test_the_cli_and_core_agree_on_the_windows_config_directory(monkeypatch, tmp_path):
    from agentic_odi_core import settings

    monkeypatch.setattr(paths.sys, "platform", "win32")
    monkeypatch.setenv("APPDATA", str(tmp_path / "roaming"))
    monkeypatch.setattr(paths.Path, "home", classmethod(lambda cls: tmp_path))

    expected = tmp_path / "roaming" / "agentic-odi"
    assert profile.config_dir() == paths.config_dir() == settings.config_dir() == expected


def test_the_cli_and_core_agree_on_the_windows_fallback_directory(monkeypatch, tmp_path):
    from agentic_odi_core import settings

    monkeypatch.setattr(paths.sys, "platform", "win32")
    monkeypatch.delenv("APPDATA", raising=False)
    monkeypatch.setattr(paths.Path, "home", classmethod(lambda cls: tmp_path))

    expected = tmp_path / "AppData" / "Roaming" / "agentic-odi"
    assert profile.config_dir() == settings.config_dir() == expected


def test_windows_config_dir_preserves_prior_xdg_and_dot_config_files(monkeypatch, tmp_path):
    from agentic_odi_core import settings

    monkeypatch.setattr(settings.sys, "platform", "win32")
    monkeypatch.delenv("XDG_CONFIG_HOME", raising=False)
    monkeypatch.setenv("APPDATA", str(tmp_path / "roaming"))
    monkeypatch.setattr(paths.Path, "home", classmethod(lambda cls: tmp_path))

    previous = tmp_path / ".config" / "agentic-odi"
    previous.mkdir(parents=True)
    (previous / "studio.json").write_text('{"theme": "dark"}', encoding="utf-8")
    (previous / "studio-secrets.json").write_text('{"api_key": "secret"}', encoding="utf-8")
    (previous / "llm_profile.json").write_text('{"model": "old-7b"}', encoding="utf-8")

    # Pre-existing destination file must never be overwritten.
    current = tmp_path / "roaming" / "agentic-odi"
    current.mkdir(parents=True)
    (current / "studio.json").write_text('{"theme": "light"}', encoding="utf-8")

    resolved = settings.config_dir()
    assert resolved == current
    assert (current / "studio.json").read_text(encoding="utf-8") == '{"theme": "light"}'
    assert (current / "studio-secrets.json").read_text(encoding="utf-8") == '{"api_key": "secret"}'
    assert (current / "llm_profile.json").read_text(encoding="utf-8") == '{"model": "old-7b"}'
    assert not (previous / "studio-secrets.json").exists()
    assert not (previous / "llm_profile.json").exists()
    assert (previous / "studio.json").exists()


def test_a_legacy_baseline_is_moved_into_the_config_directory(monkeypatch, tmp_path):
    monkeypatch.delenv("XDG_CONFIG_HOME", raising=False)
    monkeypatch.setenv("HOME", str(tmp_path))
    legacy = tmp_path / "agentic-odi"
    legacy.mkdir()
    (legacy / "baseline.json").write_text('{"product_name": "Legacy"}', encoding="utf-8")

    loaded = profile.load_baseline()

    assert loaded is not None
    assert loaded.product_name == "Legacy"
    target = tmp_path / ".config" / "agentic-odi" / "baseline.json"
    assert target.exists()
    assert not (legacy / "baseline.json").exists()
    if paths.sys.platform != "win32":
        assert (target.stat().st_mode & 0o777) == 0o600


def test_a_legacy_relative_symlink_stays_readable_after_migration(monkeypatch, tmp_path):
    monkeypatch.delenv("XDG_CONFIG_HOME", raising=False)
    monkeypatch.setenv("HOME", str(tmp_path))
    legacy = tmp_path / "agentic-odi"
    legacy.mkdir()
    actual = legacy / "actual.json"
    actual.write_text('{"model": "symlinked-7b"}', encoding="utf-8")
    link = legacy / "llm_profile.json"
    link.symlink_to("actual.json")

    loaded = profile.load_llm_profile()

    assert loaded is not None
    assert loaded.model == "symlinked-7b"
    target = tmp_path / ".config" / "agentic-odi" / "llm_profile.json"
    assert target.is_file()
    assert not target.is_symlink()
    assert not link.exists()
    assert actual.exists()


def test_a_legacy_baseline_never_overwrites_a_newer_one(monkeypatch, tmp_path):
    monkeypatch.delenv("XDG_CONFIG_HOME", raising=False)
    monkeypatch.setenv("HOME", str(tmp_path))
    legacy = tmp_path / "agentic-odi"
    legacy.mkdir()
    (legacy / "baseline.json").write_text('{"product_name": "Legacy"}', encoding="utf-8")
    current = tmp_path / ".config" / "agentic-odi"
    current.mkdir(parents=True)
    (current / "baseline.json").write_text('{"product_name": "Current"}', encoding="utf-8")

    loaded = profile.load_baseline()

    assert loaded is not None
    assert loaded.product_name == "Current"
    assert (legacy / "baseline.json").exists()


def test_a_legacy_llm_profile_is_moved_into_the_config_directory(monkeypatch, tmp_path):
    monkeypatch.delenv("XDG_CONFIG_HOME", raising=False)
    monkeypatch.setenv("HOME", str(tmp_path))
    legacy = tmp_path / "agentic-odi"
    legacy.mkdir()
    (legacy / "llm_profile.json").write_text('{"model": "legacy-7b"}', encoding="utf-8")

    loaded = profile.load_llm_profile()

    assert loaded is not None
    assert loaded.model == "legacy-7b"
    assert (tmp_path / ".config" / "agentic-odi" / "llm_profile.json").exists()
    assert not (legacy / "llm_profile.json").exists()


def test_a_legacy_baseline_moves_into_an_explicit_xdg_root(monkeypatch, tmp_path):
    monkeypatch.setenv("XDG_CONFIG_HOME", str(tmp_path / "cfg"))
    monkeypatch.setenv("HOME", str(tmp_path))
    legacy = tmp_path / "agentic-odi"
    legacy.mkdir()
    (legacy / "baseline.json").write_text('{"product_name": "Legacy"}', encoding="utf-8")

    moved = profile.migrate_legacy_config_files()

    target = tmp_path / "cfg" / "agentic-odi" / "baseline.json"
    assert moved == [target]
    assert target.exists()
    assert not (legacy / "baseline.json").exists()
    assert profile.migrate_legacy_config_files() == []


def test_migrating_with_no_legacy_profile_is_a_noop(monkeypatch, tmp_path):
    monkeypatch.delenv("XDG_CONFIG_HOME", raising=False)
    monkeypatch.setenv("HOME", str(tmp_path))
    (tmp_path / "agentic-odi").mkdir()

    assert profile.migrate_legacy_config_files() == []
    assert not (tmp_path / ".config").exists()


def test_a_failed_migration_does_not_crash_a_profile_read(monkeypatch, tmp_path, caplog):
    from agentic_odi_core import settings

    monkeypatch.delenv("XDG_CONFIG_HOME", raising=False)
    monkeypatch.setenv("HOME", str(tmp_path))
    legacy = tmp_path / "agentic-odi"
    legacy.mkdir()
    (legacy / "baseline.json").write_text('{"product_name": "Legacy"}', encoding="utf-8")

    def _refuse(*_args, **_kwargs) -> None:
        raise OSError("permission denied")

    monkeypatch.setattr(settings.os, "fsync", _refuse)

    with caplog.at_level("WARNING"):
        assert profile.baseline_exists() is False

    assert "could not move" in caplog.text
    assert (legacy / "baseline.json").exists()
    current = tmp_path / ".config" / "agentic-odi"
    assert not (current / "baseline.json").exists()
    assert list(current.glob("*.tmp")) == []
