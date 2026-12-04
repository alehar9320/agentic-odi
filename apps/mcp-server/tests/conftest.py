"""Shared fixtures for the MCP server tests.

Importing ``agentic_odi_mcp_server`` builds no store, so each test names its own
here rather than setting an environment variable before import. ``create_server()``
is the only thing that builds a store: the autouse fixture installs one over an
in-memory repository so a test that drives the module's declaration carrier
through ``Client(mcp)`` still finds a store, and the ``repository``/``mcp``
fixtures hand a test a server of its own when isolation matters.
"""

from __future__ import annotations

import os
from collections.abc import Generator

# Pinned before anything reaches the factory: a test that ever lets
# `create_server()` build its own store gets an in-memory one, not a home folder.
os.environ["AGENTIC_ODI_DB"] = ":memory:"

import pytest  # noqa: E402
from agentic_odi_core.repository import InMemoryRepository  # noqa: E402
from agentic_odi_mcp_server import create_server  # noqa: E402
from fastmcp import FastMCP  # noqa: E402


@pytest.fixture(autouse=True)
def installed_store() -> Generator[InMemoryRepository, None, None]:
    """Install a throwaway store for the module's declaration carrier."""
    repository = InMemoryRepository()
    create_server(repository=repository)
    yield repository


@pytest.fixture
def repository() -> InMemoryRepository:
    """A store this test owns outright — isolation by construction, not by clearing."""
    return InMemoryRepository()


@pytest.fixture
def mcp(repository: InMemoryRepository) -> FastMCP:
    """A server built by the factory around that store."""
    return create_server(repository=repository)
