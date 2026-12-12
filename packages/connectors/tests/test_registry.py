import time
from concurrent.futures import ThreadPoolExecutor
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


def test_concurrent_adds_do_not_lose_registrations(tmp_path: Path, monkeypatch) -> None:
    path = tmp_path / "connectors.json"
    original_load = ConnectorRegistry._load

    def slow_load(self: ConnectorRegistry):
        loaded = original_load(self)
        time.sleep(0.05)  # force the load-modify-save windows to overlap
        return loaded

    monkeypatch.setattr(ConnectorRegistry, "_load", slow_load)
    registries = [ConnectorRegistry(path), ConnectorRegistry(path)]

    with ThreadPoolExecutor(max_workers=2) as pool:
        futures = [
            pool.submit(
                registry.add,
                ConnectorConfig(name=name, kind="mcp", settings={"url": "http://x"}),
            )
            for registry, name in zip(registries, ["from-a", "from-b"], strict=True)
        ]
        for future in futures:
            future.result(timeout=30)

    monkeypatch.undo()
    assert {c.name for c in ConnectorRegistry(path).list_all()} == {"from-a", "from-b"}


def test_failed_save_leaves_the_previous_file_intact(tmp_path: Path, monkeypatch) -> None:
    registry = _registry(tmp_path)
    registry.add(ConnectorConfig(name="good", kind="mcp", settings={"url": "http://x"}))

    def crashing_dump(payload, handle, **_kwargs):
        handle.write('{"connectors": [{"name": "partial"')
        raise RuntimeError("killed mid-write")

    monkeypatch.setattr("agentic_odi_connectors.registry.json.dump", crashing_dump)

    with pytest.raises(RuntimeError, match="killed mid-write"):
        registry.add(ConnectorConfig(name="bad", kind="mcp", settings={"url": "http://y"}))

    monkeypatch.undo()
    assert [c.name for c in registry.list_all()] == ["good"]
    # No temp litter is left behind in the registry directory.
    leftovers = [p.name for p in tmp_path.iterdir() if p.name != "connectors.json"]
    assert leftovers == [] or set(leftovers) == {"connectors.json.lock"}
