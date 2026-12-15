"""Desired Outcomes CLI subcommands.

ODI keeps two outcome shapes: the desired Outcome captured against a Job, and
the Customer Outcome that pairs customer value with business value. This module
owns the former; ``customer-outcomes`` owns the latter.
"""

from __future__ import annotations

import csv
import io
import json
from pathlib import Path
from typing import TYPE_CHECKING, Any

import typer

from agentic_odi_cli import flags
from agentic_odi_cli.backend import run_tool
from agentic_odi_cli.render import (
    render_deleted,
    render_import_report,
    render_outcome,
    render_outcome_delta,
    render_outcome_list,
    render_saved,
    render_score_history,
    render_search,
)

if TYPE_CHECKING:
    from agentic_odi_core import ClaimCheck, ImportRow, Step, Theme

desired_outcomes_app = typer.Typer(help="Manage desired Outcomes.")

JSON_OPTION = typer.Option(False, "--json", help="Emit machine-readable JSON.")
THEME_OPTION = typer.Option(None, "--theme", help="Theme ID; repeat for several themes")
TAG_OPTION = typer.Option(None, "--tag", help="Tag; repeat for several tags")

EXPORT_FIELDS = (
    "id",
    "job_id",
    "step_id",
    "statement",
    "importance",
    "satisfaction",
    "opportunity_score",
)


@desired_outcomes_app.command("add")
def add(
    job_id: str = typer.Option(..., help="Job ID the outcome belongs to"),
    statement: str = typer.Option(..., help="Desired outcome statement"),
    importance: float = typer.Option(..., min=1.0, max=10.0, help="Importance score (1-10)"),
    satisfaction: float = typer.Option(..., min=1.0, max=10.0, help="Satisfaction score (1-10)"),
    step_id: str | None = typer.Option(default=None, help="Optional Step ID"),
    importance_n: int | None = typer.Option(
        default=None, min=1, help="People behind the importance score, when known"
    ),
    satisfaction_n: int | None = typer.Option(
        default=None, min=1, help="People behind the satisfaction score, when known"
    ),
    method: str | None = typer.Option(
        default=None, help="How the score was obtained: estimate (default), survey or import"
    ),
    why: str | None = typer.Option(
        None, "--why", max=500, help="Why the number was given (max 500 characters)"
    ),
    claim_check: str | None = typer.Option(
        None,
        "--claim-check",
        help="JSON claim check: the questions behind the score. Omit to record an unverified one.",
    ),
    at: str | None = typer.Option(
        default=None, help="ISO-8601 timestamp of the initial score. Defaults to now in UTC."
    ),
    json_output: bool = JSON_OPTION,
) -> None:
    """Add a desired Outcome to a Job.

    A score must carry the questions behind it. Pass ``--claim-check`` with the
    JSON you collected; without it the score is recorded as unverified, saying
    no customer questions were asked.
    """
    args: dict[str, Any] = {
        "job_id": job_id,
        "statement": statement,
        "importance": importance,
        "satisfaction": satisfaction,
    }
    if step_id is not None:
        args["step_id"] = step_id
    if importance_n is not None:
        args["importance_n"] = importance_n
    if satisfaction_n is not None:
        args["satisfaction_n"] = satisfaction_n
    if method is not None:
        args["score_method"] = method
    if why is not None:
        args["note"] = why
    if at is not None:
        args["at"] = at
    if claim_check is not None:
        try:
            args["claim_check"] = json.loads(claim_check)
        except json.JSONDecodeError as exc:
            raise typer.BadParameter(f"--claim-check must be valid JSON: {exc}") from exc
    else:
        from agentic_odi_core import manual_claim_check

        args["claim_check"] = manual_claim_check().model_dump(mode="json")
    typer.echo(
        render_saved("created", run_tool("add_outcome", args), as_json=json_output, noun="Outcome")
    )


@desired_outcomes_app.command("list")
def list_outcomes(
    job_id: str = typer.Option(..., help="Job ID to list outcomes for"),
    step_id: str | None = typer.Option(default=None, help="Filter by Step ID"),
    json_output: bool = JSON_OPTION,
) -> None:
    """List desired Outcomes for a Job."""
    args: dict[str, Any] = {"job_id": job_id}
    if step_id is not None:
        args["step_id"] = step_id
    typer.echo(render_outcome_list(run_tool("get_outcomes", args), as_json=json_output))


@desired_outcomes_app.command("export")
def export(
    job_id: str = typer.Option(..., help="Job ID to export outcomes for"),
    step_id: str | None = typer.Option(default=None, help="Filter by Step ID"),
    output_format: str = typer.Option("csv", "--format", help="Output format: csv or json."),
) -> None:
    """Export desired Outcomes to stdout, ready to pipe into another tool."""
    fmt = output_format.lower()
    if fmt not in {"csv", "json"}:
        typer.echo(f"Error: unknown format '{output_format}', expected csv or json", err=True)
        raise typer.Exit(code=1)
    args: dict[str, Any] = {"job_id": job_id}
    if step_id is not None:
        args["step_id"] = step_id
    outcomes = run_tool("get_outcomes", args)
    if not isinstance(outcomes, list):
        typer.echo(str(outcomes))
        return
    if fmt == "json":
        typer.echo(json.dumps(outcomes, indent=2))
        return
    buffer = io.StringIO()
    writer = csv.DictWriter(buffer, fieldnames=EXPORT_FIELDS, extrasaction="ignore")
    writer.writeheader()
    for item in outcomes:
        writer.writerow({field: item.get(field, "") for field in EXPORT_FIELDS})
    typer.echo(buffer.getvalue(), nl=False)


class ToolImportTarget:
    """The import loop's door to the tool layer.

    Every read and every write goes through ``run_tool``, so an imported row
    leaves exactly the way ``desired-outcomes add`` does: the same refusals, the
    same by-hand claim check behind a score, whether the backend is the local
    store or a running MCP server.
    """

    def themes(self, job_id: str) -> list[Theme]:
        from agentic_odi_core import Theme

        return [Theme.model_validate(item) for item in run_tool("list_themes", {"job_id": job_id})]

    def steps(self, job_id: str) -> list[Step]:
        from agentic_odi_core import Step

        return [Step.model_validate(item) for item in run_tool("get_job_map", {"job_id": job_id})]

    def existing_statements(self, job_id: str) -> list[str]:
        return [
            str(outcome.get("statement", ""))
            for outcome in run_tool("get_outcomes", {"job_id": job_id})
        ]

    def add_outcome(
        self,
        job_id: str,
        row: ImportRow,
        claim_check: ClaimCheck | None,
        step_id: str | None,
    ) -> str:
        args: dict[str, Any] = {"job_id": job_id, "statement": row.statement}
        if row.importance is not None:
            args["importance"] = row.importance
        if row.satisfaction is not None:
            args["satisfaction"] = row.satisfaction
        if step_id is not None:
            args["step_id"] = step_id
        if claim_check is not None:
            args["claim_check"] = claim_check.model_dump(mode="json")
        return str(run_tool("add_outcome", args)["id"])

    def assign_theme(self, outcome_ids: list[str], theme_id: str) -> None:
        run_tool("assign_theme", {"outcome_ids": outcome_ids, "theme_id": theme_id})


@desired_outcomes_app.command("import")
def import_file(
    path: str = typer.Argument(
        ..., help="CSV or XLSX of outcome rows, as a research file or ``export`` writes one"
    ),
    job_id: str = typer.Option(..., help="Job ID the outcomes belong to"),
    sheet: str | None = typer.Option(
        None,
        "--sheet",
        help="Read that sheet; required when the workbook holds rows in more than one",
    ),
    dry_run: bool = typer.Option(
        False, "--dry-run", help="Report what this file would do without writing it"
    ),
    json_output: bool = JSON_OPTION,
) -> None:
    """Import a spreadsheet of desired Outcomes in one reviewable run.

    The rows go through the same door as ``desired-outcomes add``, so a row the
    CLI would refuse is refused here too: it is reported with its line number in
    the file and the rest still land. A row that carries scores is recorded as a
    by-hand score, because a spreadsheet is not an interview. ``--dry-run``
    writes nothing and reports what the real run would do. There is no undo token
    for an import — take a row back with ``desired-outcomes delete``.

    A ``.xlsx`` is read by its stored values, never by computing a formula: a
    sheet with rows in more than one tab has to be named with ``--sheet``.
    """
    run_tool("get_job", {"job_id": job_id})
    try:
        source = Path(path).read_bytes()
    except OSError as exc:
        typer.echo(f"Error: cannot read {path}: {exc.strerror or exc}", err=True)
        raise typer.Exit(code=1) from exc

    from agentic_odi_core import (
        SheetSelectionError,
        UnsupportedFormatError,
        XlsxExtraMissingError,
        format_for_name,
        import_outcomes,
        parse_outcome_table,
    )

    try:
        #: The name picks the reader, so a person's ``Save as`` is the only format signal either
        #: door needs, and both doors read it here rather than in two places.
        table = parse_outcome_table(source, fmt=format_for_name(path), sheet=sheet)
    except (UnsupportedFormatError, SheetSelectionError, XlsxExtraMissingError) as exc:
        #: A file this build cannot read, or a workbook that does not say which sheet it means,
        #: is a mistake about the request, not a row's fault: one sentence, nothing written.
        typer.echo(f"Error: {exc}", err=True)
        raise typer.Exit(code=1) from exc

    report = import_outcomes(table, ToolImportTarget(), job_id=job_id, dry_run=dry_run)
    typer.echo(render_import_report(report, as_json=json_output))


@desired_outcomes_app.command("get")
def get(
    outcome_id: str = typer.Argument(..., help="Outcome ID"), json_output: bool = JSON_OPTION
) -> None:
    """Get a desired Outcome by ID."""
    outcome = run_tool("get_outcome", {"outcome_id": outcome_id})
    latest_note = None if json_output else _latest_note(outcome_id)
    interval = None if json_output else run_tool("get_outcome_interval", {"outcome_id": outcome_id})
    typer.echo(
        render_outcome(outcome, as_json=json_output, latest_note=latest_note, interval=interval)
    )


def _latest_note(outcome_id: str) -> str | None:
    """The reason recorded with the most recent accepted score change.

    Read from the snapshot history rather than the Outcome record: a note is
    metadata on a score change, not a field. The most recent snapshot's note is
    returned when present; an outcome with no history, or a latest change with
    no reason, yields ``None`` so the detail line is omitted rather than faked.
    """
    snapshots = run_tool("get_outcome_history", {"outcome_id": outcome_id})
    if not isinstance(snapshots, list) or not snapshots:
        return None
    note = snapshots[-1].get("note")
    return note or None


@desired_outcomes_app.command("search")
def search(
    text: str | None = typer.Option(
        None,
        help="Case-insensitive substring of statements, theme names, and evidence",
    ),
    stage: str | None = typer.Option(None, help="Job-map stage, e.g. execute"),
    theme: list[str] | None = THEME_OPTION,
    confidence: str | None = typer.Option(None, help="scored or unscored"),
    tag: list[str] | None = TAG_OPTION,
    min_score: float | None = typer.Option(None, help="Lowest opportunity score (inclusive)"),
    max_score: float | None = typer.Option(None, help="Highest opportunity score (inclusive)"),
    job_id: str | None = typer.Option(None, help="Limit the search to one job"),
    with_children: bool = typer.Option(
        False,
        "--with-children",
        help="Let each --theme stand for the themes filed under it too",
    ),
    sort: str = typer.Option("opportunity_score", help="opportunity_score or insertion"),
    limit: int | None = typer.Option(None, help="Page size"),
    offset: int = typer.Option(0, help="Skip this many results"),
    json_output: bool = JSON_OPTION,
) -> None:
    """Search the outcome library without leaving the terminal.

    One query, one answer everywhere: the CLI and ``GET /api/outcomes/search``
    run the same core search and get the same ids, total, and facet counts.
    """
    args: dict[str, Any] = {
        "text": text,
        "stage": stage,
        "confidence": confidence,
        "min_score": min_score,
        "max_score": max_score,
        "job_id": job_id,
        "include_children": with_children,
        "sort": sort,
        "limit": limit,
        "offset": offset,
    }
    if theme:
        args["theme_ids"] = theme
    if tag:
        args["tags"] = tag
    result = run_tool("search_outcomes", args)
    theme_names = {} if json_output else _theme_names()
    typer.echo(render_search(result, as_json=json_output, theme_names=theme_names))


def _theme_names() -> dict[str, str]:
    return {
        str(item.get("id", "")): str(item.get("name", "")) for item in run_tool("list_themes", {})
    }


@desired_outcomes_app.command("update")
def update(
    outcome_id: str = typer.Argument(..., help="Outcome ID"),
    statement: str | None = typer.Option(default=None, help="New statement"),
    importance: float | None = typer.Option(default=None, min=1.0, max=10.0),
    satisfaction: float | None = typer.Option(default=None, min=1.0, max=10.0),
    step_id: str | None = typer.Option(default=None, help="Move to a Step"),
    importance_n: int | None = typer.Option(default=None, min=1, help="People behind importance"),
    satisfaction_n: int | None = typer.Option(
        default=None, min=1, help="People behind satisfaction"
    ),
    method: str | None = typer.Option(
        default=None, help="How the score was obtained: estimate, survey or import"
    ),
    why: str | None = typer.Option(
        None, "--why", max=500, help="Why the number was given (max 500 characters)"
    ),
    at: str | None = typer.Option(
        default=None, help="ISO-8601 timestamp of the change. Defaults to now in UTC."
    ),
    note: str | None = typer.Option(default=None, help="Why the score changed."),
    json_output: bool = JSON_OPTION,
) -> None:
    """Update a desired Outcome."""
    args: dict[str, Any] = {"outcome_id": outcome_id}
    if statement is not None:
        args["statement"] = statement
    if importance is not None:
        args["importance"] = importance
    if satisfaction is not None:
        args["satisfaction"] = satisfaction
    if step_id is not None:
        args["step_id"] = step_id
    if importance_n is not None:
        args["importance_n"] = importance_n
    if satisfaction_n is not None:
        args["satisfaction_n"] = satisfaction_n
    if method is not None:
        args["score_method"] = method
    if why is not None:
        args["note"] = why
    if at is not None:
        args["at"] = at
    if note is not None:
        args["note"] = note
    typer.echo(
        render_saved(
            "updated", run_tool("update_outcome", args), as_json=json_output, noun="Outcome"
        )
    )


@desired_outcomes_app.command("history")
def history(
    outcome_id: str = typer.Argument(..., help="Outcome ID"),
    since: str | None = typer.Option(
        None, "--since", help="Baseline timestamp; the last snapshot at or before it"
    ),
    why: bool = typer.Option(
        False, "--why", help="Show the signed change from the baseline, not just the states"
    ),
    json_output: bool = JSON_OPTION,
) -> None:
    """Show an Outcome's accepted score snapshots, oldest first."""
    snapshots = run_tool("get_outcome_history", {"outcome_id": outcome_id})
    if not why:
        typer.echo(render_score_history(snapshots, as_json=json_output))
        return
    args: dict[str, Any] = {"outcome_id": outcome_id}
    if since is not None:
        args["since"] = since
    delta = run_tool("get_outcome_delta", args)
    if json_output:
        typer.echo(json.dumps({"history": snapshots, "delta": delta}, indent=2, sort_keys=True))
        return
    typer.echo(render_score_history(snapshots, as_json=False))
    typer.echo(render_outcome_delta(delta))


@desired_outcomes_app.command("evaluate")
def evaluate(
    statement: str = typer.Argument(..., help="Outcome statement to check"),
    job_id: str | None = typer.Option(default=None, help="Job to compare against"),
    json_output: bool = JSON_OPTION,
) -> None:
    """Evaluate an outcome statement against ODI format rules."""
    args: dict[str, Any] = {"statement": statement}
    if job_id is not None:
        args["job_id"] = job_id
    result = run_tool("evaluate_outcome", args)
    if json_output:
        typer.echo(result if isinstance(result, str) else json.dumps(result))
        return
    parsed = json.loads(result) if isinstance(result, str) else result
    verdict = "passes" if parsed.get("valid") else "needs work"
    typer.echo(f"{verdict}: {statement}")
    for problem in parsed.get("issues", []):
        typer.echo(f"  - {problem}")
    if flags.is_enabled("advanced_metrics"):
        for suggestion in parsed.get("suggestions", []):
            typer.echo(f"  Suggestion: {suggestion}")


@desired_outcomes_app.command("value")
def value(
    outcome_id: str = typer.Argument(..., help="Outcome ID"),
    estimate: float | None = typer.Option(
        None, "--estimate", help="What the outcome is worth. Omit to clear the value."
    ),
    unit: str | None = typer.Option(None, "--unit", help="currency, users, accounts, or hours"),
    basis: str = typer.Option("estimate", "--basis", help="estimate, market, or pilot"),
    n: int | None = typer.Option(None, "--n", help="People behind the estimate"),
    source: str | None = typer.Option(
        None, "--source", help="Where a market/pilot estimate came from"
    ),
    json_output: bool = JSON_OPTION,
) -> None:
    """Record what an opportunity is worth, with its unit and its basis."""
    args: dict[str, Any] = {"outcome_id": outcome_id, "estimate": estimate, "basis": basis}
    if unit is not None:
        args["unit"] = unit
    if n is not None:
        args["n"] = n
    if source is not None:
        args["source"] = source
    typer.echo(
        render_saved(
            "valued", run_tool("set_outcome_value", args), as_json=json_output, noun="Outcome"
        )
    )


@desired_outcomes_app.command("delete")
def delete(
    outcome_id: str = typer.Argument(..., help="Outcome ID"),
    yes: bool = typer.Option(False, "--yes", "-y", help="Skip confirmation"),
    json_output: bool = JSON_OPTION,
) -> None:
    """Delete a desired Outcome."""
    if not yes:
        confirm = typer.confirm(f"Delete outcome {outcome_id}?")
        if not confirm:
            raise typer.Exit()
    typer.echo(
        render_deleted(
            run_tool("delete_outcome", {"outcome_id": outcome_id}),
            as_json=json_output,
            noun="outcome",
        )
    )
