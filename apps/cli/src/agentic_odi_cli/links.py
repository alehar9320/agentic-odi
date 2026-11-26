"""Links CLI subcommands.

A link is a typed edge between two ODI entities — "this evidence supports that
outcome", "this outcome is a step of that job". The CLI is a thin client over
the tool layer: it resolves a backend and calls ``links_add``, ``links_list``
and ``links_remove`` by name, so the local store and an MCP server share one
code path.
"""

from __future__ import annotations

import json
from enum import Enum
from typing import Any

import typer

from agentic_odi_cli.backend import run_tool
from agentic_odi_cli.render import render_link_list

links_app = typer.Typer(help="Manage typed links between ODI entities.")

JSON_OPTION = typer.Option(False, "--json", help="Emit machine-readable JSON.")


#: The five relationship kinds, declared locally so loading the CLI never
#: imports the core domain layer just to print ``--help`` (see
#: ``apps/cli/tests/test_startup_perf.py``). A test pins this to
#: ``agentic_odi_core.RelationshipType`` so the two vocabularies cannot drift.
class RelationshipType(str, Enum):
    EVIDENCE_FOR = "evidence_for"
    OUTCOME_OF = "outcome_of"
    BLOCKED_BY = "blocked_by"
    DUPLICATES = "duplicates"
    RELATES_TO = "relates_to"


def _fail(message: str) -> None:
    typer.secho(f"Error: {message}", fg="red", err=True)
    raise typer.Exit(1)


@links_app.command("add")
def add(
    source_type: str = typer.Option(
        ...,
        "--source-type",
        help="Type of the source entity (job|step|outcome|evidence|segment|strategy)",
    ),
    source_id: str = typer.Option(..., "--source-id", help="ID of the source entity"),
    target_type: str = typer.Option(
        ...,
        "--target-type",
        help="Type of the target entity (job|step|outcome|evidence|segment|strategy)",
    ),
    target_id: str = typer.Option(..., "--target-id", help="ID of the target entity"),
    relationship_type: RelationshipType = typer.Option(  # noqa: B008
        RelationshipType.RELATES_TO,
        "--relationship-type",
        help="The kind of edge this is",
    ),
    external_system: str | None = typer.Option(
        default=None,
        help="External system the target lives in (jira|linear|jpd|github|notion)",
    ),
    external_id: str | None = typer.Option(
        default=None, help="Target ID inside that external system"
    ),
    preview: str | None = typer.Option(
        default=None,
        help="Cached preview of the target entity, as a JSON object",
    ),
    json_output: bool = JSON_OPTION,
) -> None:
    """Create a typed link between two entities."""
    args: dict[str, Any] = {
        "source_type": source_type,
        "source_id": source_id,
        "target_type": target_type,
        "target_id": target_id,
        "relationship_type": relationship_type.value,
    }
    if external_system is not None:
        args["external_system"] = external_system
    if external_id is not None:
        args["external_id"] = external_id
    if preview is not None:
        try:
            args["preview"] = json.loads(preview)
        except json.JSONDecodeError as exc:
            _fail(f"--preview is not valid JSON: {exc}")
    created = run_tool("links_add", args)
    if not isinstance(created, dict):
        typer.echo(
            json.dumps(created, indent=2, ensure_ascii=False) if json_output else str(created)
        )
        return
    if json_output:
        typer.echo(json.dumps(created, indent=2, ensure_ascii=False))
    else:
        typer.echo(f"Created link: {created.get('id', '')}")


@links_app.command("list")
def list_links(
    source_type: str | None = typer.Option(default=None, help="Filter by source type"),
    source_id: str | None = typer.Option(default=None, help="Filter by source ID"),
    target_type: str | None = typer.Option(default=None, help="Filter by target type"),
    target_id: str | None = typer.Option(default=None, help="Filter by target ID"),
    relationship_type: str | None = typer.Option(default=None, help="Filter by relationship type"),
    limit: int | None = typer.Option(default=None, help="Maximum number of links to return"),
    offset: int = typer.Option(default=0, help="Number of links to skip"),
    json_output: bool = JSON_OPTION,
) -> None:
    """List links, optionally filtered by source, target, or relationship type."""
    args: dict[str, Any] = {}
    if source_type is not None:
        args["source_type"] = source_type
    if source_id is not None:
        args["source_id"] = source_id
    if target_type is not None:
        args["target_type"] = target_type
    if target_id is not None:
        args["target_id"] = target_id
    if relationship_type is not None:
        args["relationship_type"] = relationship_type
    if limit is not None:
        args["limit"] = limit
    args["offset"] = offset
    typer.echo(render_link_list(run_tool("links_list", args), as_json=json_output))


@links_app.command("remove")
def remove(
    link_id: str = typer.Option(..., "--link-id", help="Link ID"),
    yes: bool = typer.Option(False, "--yes", "-y", help="Skip confirmation"),
    json_output: bool = JSON_OPTION,
) -> None:
    """Remove a link by ID."""
    if not yes:
        confirm = typer.confirm(f"Remove link {link_id}?")
        if not confirm:
            raise typer.Exit()
    run_tool("links_remove", {"link_id": link_id})
    if json_output:
        typer.echo(json.dumps({"id": link_id, "deleted": True}, indent=2, ensure_ascii=False))
    else:
        typer.echo(f"Removed link: {link_id}")
