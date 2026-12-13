"""Solutions CLI subcommands.

A solution is a proposed answer to one or more underserved outcomes. It records a
hypothesis, the outcomes it serves, and its status through review. The CLI
reuses the same MCP tool surface so the underserved gate is enforced by the
same code path rather than re-implemented here.
"""

from __future__ import annotations

from typing import Any

import typer

from agentic_odi_cli.backend import run_tool
from agentic_odi_cli.render import (
    render_saved,
    render_solution_list,
)

solutions_app = typer.Typer(help="Propose and review solutions for underserved outcomes.")

JSON_OPTION = typer.Option(False, "--json", help="Emit machine-readable JSON.")


@solutions_app.command("add")
def add(
    title: str = typer.Option(..., help="Short label for the proposed solution"),  # noqa: B008
    hypothesis: str = typer.Option(..., help="Why this solution would serve the linked outcomes"),  # noqa: B008
    outcome_id: list[str] = typer.Option(  # noqa: B008
        ..., "--outcome-id", help="Underserved outcome ID this solution serves (repeatable)"
    ),
    strategy_path: str | None = typer.Option(
        None, help="Stage 6 path this candidate bets on: differentiated | disruptive | new_market"
    ),  # noqa: B008
    evidence_id: list[str] = typer.Option(  # noqa: B008
        [], "--evidence-id", help="Evidence ID supporting the hypothesis (repeatable)"
    ),
    json_output: bool = JSON_OPTION,
) -> None:
    """Add a proposed solution for underserved outcomes."""
    args: dict[str, Any] = {
        "title": title,
        "hypothesis": hypothesis,
        "outcome_ids": outcome_id,
        "evidence_ids": evidence_id,
    }
    if strategy_path is not None:
        args["strategy_path"] = strategy_path
    typer.echo(
        render_saved(
            "created", run_tool("add_solution", args), as_json=json_output, noun="Solution"
        )
    )


@solutions_app.command("list")
def list_solutions(
    job_id: str | None = typer.Option(default=None, help="Filter by Job"),  # noqa: B008
    status: str | None = typer.Option(default=None, help="Filter by status"),  # noqa: B008
    json_output: bool = JSON_OPTION,
) -> None:
    """List proposed solutions."""
    args: dict[str, Any] = {}
    if job_id is not None:
        args["job_id"] = job_id
    if status is not None:
        args["status"] = status
    typer.echo(render_solution_list(run_tool("list_solutions", args), as_json=json_output))


@solutions_app.command("update")
def update(
    solution_id: str = typer.Argument(..., help="Solution ID"),
    status: str = typer.Option(
        ..., "--status", help="New status: proposed | accepted | rejected | merged | parked"
    ),  # noqa: B008
    json_output: bool = JSON_OPTION,
) -> None:
    """Update a solution's status."""
    args: dict[str, Any] = {"solution_id": solution_id, "status": status}
    typer.echo(
        render_saved(
            "updated", run_tool("update_solution", args), as_json=json_output, noun="Solution"
        )
    )
