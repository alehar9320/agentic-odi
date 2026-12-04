"""Importing the MCP server must not build a store or touch the filesystem.

The module used to run ``build_repository()`` at import, which read
``AGENTIC_ODI_DB``, created ``~/.agentic-odi``, opened the database, and replayed
the event log before ``main()`` ran. A fresh process now imports with no side
effect, and a tool answers once ``create_server()`` names a store.

``test_server_import.py`` covers the import and ``--help`` paths on their own;
this test carries the second half — that the store the factory builds is the one
the tools use.
"""

from __future__ import annotations

import os
import subprocess
import sys
from pathlib import Path

_IMPORT_SCRIPT = """
import os
import sqlite3


def _explode(*args, **kwargs):
    raise AssertionError("import must not touch the filesystem or the store")


os.makedirs = _explode
sqlite3.connect = _explode

import agentic_odi_mcp_server.mcp_server  # noqa: E402

home = os.environ["HOME"]
assert not os.path.exists(os.path.join(home, ".agentic-odi")), "import created the data dir"

import asyncio  # noqa: E402

from agentic_odi_core import InMemoryRepository  # noqa: E402
from agentic_odi_mcp_server import create_server  # noqa: E402
from fastmcp import Client  # noqa: E402


async def _call_a_tool() -> str:
    server = create_server(repository=InMemoryRepository())
    async with Client(server) as client:
        result = await client.call_tool("add_job", {"name": "Onboard a customer"})
    return result.content[0].text


assert "Job created successfully" in asyncio.run(_call_a_tool())
print("import-clean")
"""


def test_import_has_no_side_effects_and_the_factory_serves_a_tool(tmp_path: Path) -> None:
    env = {**os.environ, "HOME": str(tmp_path)}
    env.pop("AGENTIC_ODI_DB", None)

    result = subprocess.run(
        [sys.executable, "-c", _IMPORT_SCRIPT],
        capture_output=True,
        text=True,
        env=env,
        timeout=120,
    )

    assert result.returncode == 0, result.stderr
    assert "import-clean" in result.stdout
    assert not (tmp_path / ".agentic-odi").exists()
