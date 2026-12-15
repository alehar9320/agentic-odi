from pathlib import Path

import pytest
from agentic_odi_connectors.models import ConnectorConfig
from agentic_odi_connectors.registry import (
    ConnectorNotFoundError,
    ConnectorRegistry,
    DuplicateConnectorError,
    UnknownConnectorKindError,
)


def test_delete_removes_connector(tmp_path: Path) -> None:
    registry = _registry(tmp_path)
    registry.add(
        ConnectorConfig(name="gong", kind="mcp", settings={"url": "http://localhost:1/mcp"})
    )

    assert registry.delete("gong") is True
    assert registry.list_all() == []


def test_delete_missing_raises(tmp_path: Path) -> None:
    registry = _registry(tmp_path)

    with pytest.raises(ConnectorNotFoundError):
        registry.delete("missing")


def _registry(tmp_path: Path) -> ConnectorRegistry:
    return ConnectorRegistry(tmp_path / "connectors.json")


def test_add_persists_connector(tmp_path: Path) -> None:
    registry = _registry(tmp_path)
    config = ConnectorConfig(
        name="gong",
        kind="mcp",
        settings={"url": "http://localhost:9000/mcp"},
    )

    registry.add(config)

    stored = registry.list_all()
    assert len(stored) == 1
    assert stored[0].name == "gong"
    assert stored[0].kind == "mcp"
    assert stored[0].settings["url"] == "http://localhost:9000/mcp"


def test_list_returns_added_connectors(tmp_path: Path) -> None:
    registry = _registry(tmp_path)
    registry.add(
        ConnectorConfig(name="one", kind="mcp", settings={"url": "http://localhost:1/mcp"})
    )
    registry.add(
        ConnectorConfig(name="two", kind="mcp", settings={"url": "http://localhost:2/mcp"})
    )

    names = {item.name for item in registry.list_all()}

    assert names == {"one", "two"}


def test_add_rejects_duplicate_name(tmp_path: Path) -> None:
    registry = _registry(tmp_path)
    config = ConnectorConfig(name="gong", kind="mcp", settings={"url": "http://localhost:1/mcp"})
    registry.add(config)

    with pytest.raises(DuplicateConnectorError):
        registry.add(config)


def test_add_rejects_unknown_kind(tmp_path: Path) -> None:
    registry = _registry(tmp_path)

    with pytest.raises(UnknownConnectorKindError) as exc_info:
        registry.add(ConnectorConfig(name="jira", kind="salesforce", settings={}))

    assert exc_info.value.kind == "salesforce"


def test_get_returns_matching_connector(tmp_path: Path) -> None:
    registry = _registry(tmp_path)
    registry.add(
        ConnectorConfig(name="gong", kind="mcp", settings={"url": "http://localhost:1/mcp"})
    )

    found = registry.get("gong")

    assert found.name == "gong"


def test_get_missing_raises(tmp_path: Path) -> None:
    registry = _registry(tmp_path)

    with pytest.raises(ConnectorNotFoundError):
        registry.get("missing")


def test_load_roundtrip(tmp_path: Path) -> None:
    path = tmp_path / "connectors.json"
    first = ConnectorRegistry(path)
    first.add(ConnectorConfig(name="gong", kind="mcp", settings={"url": "http://localhost:1/mcp"}))

    second = ConnectorRegistry(path)
    loaded = second.list_all()

    assert len(loaded) == 1
    assert loaded[0].name == "gong"


def test_save_writes_an_owner_only_file(tmp_path: Path) -> None:
    import stat

    registry = _registry(tmp_path)
    registry.add(
        ConnectorConfig(name="gong", kind="mcp", settings={"url": "http://localhost:1/mcp"})
    )

    assert stat.S_IMODE(registry.path.stat().st_mode) == 0o600


def test_save_leaves_the_previous_file_intact_when_replace_fails(tmp_path, monkeypatch) -> None:
    import os

    registry = _registry(tmp_path)
    registry.add(
        ConnectorConfig(name="gong", kind="mcp", settings={"url": "http://localhost:1/mcp"})
    )

    def _fail(*_args, **_kwargs):
        raise OSError("disk full")

    monkeypatch.setattr(os, "replace", _fail)

    with pytest.raises(OSError, match="disk full"):
        registry.add(
            ConnectorConfig(name="jira", kind="rest", settings={"url": "https://x.example"})
        )

    assert [item.name for item in registry.list_all()] == ["gong"]
    assert list(tmp_path.glob(".connectors-*.tmp")) == []


def test_save_closes_descriptor_when_chmod_fails(tmp_path, monkeypatch) -> None:
    import os

    registry = _registry(tmp_path)
    closed_fds: list[int] = []
    real_close = os.close

    def _tracking_close(fd: int) -> None:
        closed_fds.append(fd)
        real_close(fd)

    def _fail_chmod(*_args, **_kwargs) -> None:
        raise PermissionError("chmod blocked")

    monkeypatch.setattr(os, "close", _tracking_close)
    monkeypatch.setattr(os, "chmod", _fail_chmod)

    with pytest.raises(PermissionError, match="chmod blocked"):
        registry.add(
            ConnectorConfig(name="gong", kind="mcp", settings={"url": "http://localhost:1/mcp"})
        )

    assert len(closed_fds) == 1
    assert list(tmp_path.glob(".connectors-*.tmp")) == []
