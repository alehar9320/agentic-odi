"""Solutions CLI subcommands.

A solution is a proposed bet that serves one or more underserved outcomes.
The ``solutions`` group is deliberately separate from ``candidates``: a
candidate is an outcome proposed from a quote, a solution is a bet proposed for
outcomes that already exist. Every command goes through ``run_tool``, so the
reading and update paths are the ones the MCP tools use. Recording a new
solution needs ``add_solution`` (#988), which the CLI does not call yet.
"""

from __future__ import annotations

from typing import Any

import typer

from agentic_odi_cli.backend import run_tool
from agentic_odi_cli.render import render_saved, render_solution_list

solutions_app = typer.Typer(help="Propose and review solutions for underserved outcomes.")

JSON_OPTION = typer.Option(False, "--json", help="Emit machine-readable JSON.")


@solutions_app.command("list")
def list_solutions(
    job_id: str | None = typer.Option(
        default=None, help="Only solutions serving an outcome of this Job"
    ),
    status: str | None = typer.Option(
        default=None,
        help="Filter by status: proposed, accepted, rejected, merged, or parked",
    ),
    limit: int | None = typer.Option(default=None, help="Maximum rows to show"),
    offset: int = typer.Option(0, help="Rows to skip before showing results"),
    json_output: bool = JSON_OPTION,
) -> None:
    """List proposed solutions, newest first."""
    args: dict[str, Any] = {}
    if job_id is not None:
        args["job_id"] = job_id
    if status is not None:
        args["status"] = status
    if limit is not None:
        args["limit"] = limit
    if offset:
        args["offset"] = offset
    typer.echo(render_solution_list(run_tool("list_solutions", args), as_json=json_output))


@solutions_app.command("update")
def update(
    solution_id: str = typer.Argument(..., help="Solution ID"),
    status: str = typer.Option(
        ..., "--status", help="proposed, accepted, rejected, merged, or parked"
    ),
    json_output: bool = JSON_OPTION,
) -> None:
    """Move a solution through its life: proposed, accepted, rejected, merged, parked."""
    args: dict[str, Any] = {"solution_id": solution_id, "status": status}
    typer.echo(
        render_saved(
            "updated",
            run_tool("update_solution", args),
            as_json=json_output,
            noun="Solution",
        )
    )
