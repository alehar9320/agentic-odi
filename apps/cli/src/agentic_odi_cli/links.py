"""Typed links between ODI entities, from the terminal.

A link is a first-class edge ("this evidence supports that outcome") rather
than prose. This group is a thin client over the tool layer: it calls
``run_tool`` like every other command, so the same handlers serve the local
SQLite store and a remote MCP server.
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


class SourceType(str, Enum):
    JOB = "job"
    STEP = "step"
    OUTCOME = "outcome"
    EVIDENCE = "evidence"
    SEGMENT = "segment"
    STRATEGY = "strategy"


class RelationshipType(str, Enum):
    EVIDENCE_FOR = "evidence_for"
    OUTCOME_OF = "outcome_of"
    BLOCKED_BY = "blocked_by"
    DUPLICATES = "duplicates"
    RELATES_TO = "relates_to"


def _parse_preview(preview: str | None) -> dict[str, Any] | None:
    """Parse the optional ``--preview`` JSON string, or fail cleanly."""
    if preview is None:
        return None
    try:
        parsed = json.loads(preview)
    except json.JSONDecodeError as exc:
        typer.secho(f"Error: --preview is not valid JSON: {exc}", fg="red", err=True)
        raise typer.Exit(1) from exc
    if not isinstance(parsed, dict):
        typer.secho("Error: --preview must be a JSON object", fg="red", err=True)
        raise typer.Exit(1)
    return parsed


@links_app.command("add")
def add(
    source_type: SourceType = typer.Option(  # noqa: B008
        ..., "--source-type", help="Type of the source entity"
    ),
    source_id: str = typer.Option(..., "--source-id", help="ID of the source entity"),
    target_type: SourceType = typer.Option(  # noqa: B008
        ..., "--target-type", help="Type of the target entity"
    ),
    target_id: str = typer.Option(..., "--target-id", help="ID of the target entity"),
    relationship_type: RelationshipType = typer.Option(  # noqa: B008
        ..., "--relationship-type", help="How the two entities relate"
    ),
    external_system: str | None = typer.Option(
        default=None, help="External system the target lives in (jira|linear|jpd|github|notion)"
    ),
    external_id: str | None = typer.Option(
        default=None, help="Target ID inside that external system"
    ),
    preview: str | None = typer.Option(
        default=None, help="Cached preview of the target as a JSON object"
    ),
    json_output: bool = JSON_OPTION,
) -> None:
    """Create a typed link between two entities."""
    args: dict[str, Any] = {
        "source_type": source_type.value,
        "source_id": source_id,
        "target_type": target_type.value,
        "target_id": target_id,
        "relationship_type": relationship_type.value,
    }
    if external_system is not None:
        args["external_system"] = external_system
    if external_id is not None:
        args["external_id"] = external_id
    parsed_preview = _parse_preview(preview)
    if parsed_preview is not None:
        args["preview"] = parsed_preview
    created = run_tool("links_add", args)
    if json_output:
        typer.echo(json.dumps(created, indent=2, ensure_ascii=False))
    else:
        typer.echo(f"Link created: {created.get('id', '')}")


@links_app.command("list")
def list_links(
    source_type: SourceType | None = typer.Option(  # noqa: B008
        None, "--source-type", help="Filter by source type"
    ),
    source_id: str | None = typer.Option(None, "--source-id", help="Filter by source ID"),
    target_type: SourceType | None = typer.Option(  # noqa: B008
        None, "--target-type", help="Filter by target type"
    ),
    target_id: str | None = typer.Option(None, "--target-id", help="Filter by target ID"),
    relationship_type: RelationshipType | None = typer.Option(  # noqa: B008
        None, "--relationship-type", help="Filter by relationship"
    ),
    limit: int | None = typer.Option(None, "--limit", help="Maximum rows to return"),
    offset: int | None = typer.Option(None, "--offset", help="Rows to skip"),
    json_output: bool = JSON_OPTION,
) -> None:
    """List links, optionally filtered by source, target, or relationship."""
    args: dict[str, Any] = {}
    if source_type is not None:
        args["source_type"] = source_type.value
    if source_id is not None:
        args["source_id"] = source_id
    if target_type is not None:
        args["target_type"] = target_type.value
    if target_id is not None:
        args["target_id"] = target_id
    if relationship_type is not None:
        args["relationship_type"] = relationship_type.value
    if limit is not None:
        args["limit"] = limit
    if offset is not None:
        args["offset"] = offset
    typer.echo(render_link_list(run_tool("links_list", args), as_json=json_output))


@links_app.command("remove")
def remove(
    link_id: str = typer.Option(..., "--link-id", help="ID of the link to remove"),
    json_output: bool = JSON_OPTION,
) -> None:
    """Remove a link by ID."""
    removed = run_tool("links_remove", {"link_id": link_id})
    if not removed:
        typer.secho(f"Error: no link with id {link_id}", fg="red", err=True)
        raise typer.Exit(1)
    if json_output:
        typer.echo(json.dumps({"id": link_id, "deleted": True}))
    else:
        typer.echo(f"Deleted link: {link_id}")
