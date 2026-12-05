"""Name a store for every contract test that drives the live MCP registry.

``Client(mcp)`` drives the module's declaration carrier, and its tools read the
store ``create_server()`` built. Installing one here makes that dependency
explicit and independent of collection order and worker assignment, so a file
that lands in a fresh ``-n auto`` worker still finds a store.

A test that wants a store of its own builds another server with
``create_server(repository=InMemoryRepository())``.
"""

from __future__ import annotations

from collections.abc import Generator

import pytest
from agentic_odi_core.repository import InMemoryRepository
from agentic_odi_mcp_server import create_server


@pytest.fixture(autouse=True)
def _installed_store() -> Generator[InMemoryRepository, None, None]:
    """Install a throwaway store; the module never builds one at import."""
    repository = InMemoryRepository()
    create_server(repository=repository)
    yield repository
