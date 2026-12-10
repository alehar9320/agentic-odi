"""Name a store for every contract test that drives the live MCP registry.

The registry is a module-level global: a test that reaches it through
``Client(mcp)`` needs ``configure()`` to have run in its own process, because the
server's lifespan calls ``shutdown_store()`` on exit and that raises when nothing
was configured.

This fixture used to live in ``test_mcp_contract.py`` alone. That worked only
because pytest collected that file before its neighbours in the same process; a
single worker therefore configured the server for everybody. Under ``-n auto``
each file can land in a different worker, and the snapshot tests found the
registry unconfigured. Configuring here makes the dependency explicit and
independent of collection order and worker assignment.
"""

from __future__ import annotations

import pytest
from agentic_odi_core.repository import InMemoryRepository
from agentic_odi_mcp_server import mcp_server


@pytest.fixture(autouse=True)
def _configured() -> None:
    """Name a store explicitly; the module no longer builds one at import."""
    mcp_server.configure(InMemoryRepository())
