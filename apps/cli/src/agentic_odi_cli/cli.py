"""Main CLI entry point."""

import hashlib
import json
import logging
import os
import sys
import tempfile
import threading
import time
from datetime import datetime, timezone
from pathlib import Path
from typing import Any

import typer

from agentic_odi_cli import context, paths, update, version
from agentic_odi_cli.alternatives import alternatives_app
from agentic_odi_cli.backend import run_tool
from agentic_odi_cli.bets import bets_app
from agentic_odi_cli.brief import brief_app
from agentic_odi_cli.connectors import connectors_app
from agentic_odi_cli.customer_outcomes import customer_outcomes_app, score
from agentic_odi_cli.data import data_app
from agentic_odi_cli.decide import decide_app
from agentic_odi_cli.demo import demo_app
from agentic_odi_cli.desired_outcomes import desired_outcomes_app
from agentic_odi_cli.evidence import evidence_app
from agentic_odi_cli.interviews import candidates_app, interviews_app
from agentic_odi_cli.jobs import jobs_app
from agentic_odi_cli.links import links_app
from agentic_odi_cli.onboard import maybe_run_first_launch
from agentic_odi_cli.profile import app as profile_app
from agentic_odi_cli.profile import setup_wizard
from agentic_odi_cli.render import render_funnel_summary, render_job_summary
from agentic_odi_cli.review import review_app
from agentic_odi_cli.roadmap import roadmap_app
from agentic_odi_cli.schedule import schedule_app
from agentic_odi_cli.score_pass import score_pass
from agentic_odi_cli.segments import segments_app
from agentic_odi_cli.settings import settings_app
from agentic_odi_cli.signals import signals_app
from agentic_odi_cli.solutions import solutions_app
from agentic_odi_cli.steps import steps_app
from agentic_odi_cli.strategy import strategy_app
from agentic_odi_cli.studies import studies_app
from agentic_odi_cli.survey import survey_app
from agentic_odi_cli.themes import themes_app
from agentic_odi_cli.top import register as register_top
from agentic_odi_cli.version import __version__  # noqa: F401  (re-exported for tests)

app = typer.Typer(
    name="agentic-odi-cli",
    help="Agentic ODI CLI - Tool for managing Jobs-to-be-Done (JTBD) and ODI workflows.",
    no_args_is_help=False,
)
app.add_typer(connectors_app, name="connectors")
app.add_typer(jobs_app, name="jobs", help="Manage Jobs-to-be-Done.")
app.add_typer(
    schedule_app, name="schedule", help="Schedule and manage background cloud agent tasks."
)
app.add_typer(steps_app, name="steps", help="Manage Job-map Steps.")
app.add_typer(desired_outcomes_app, name="desired-outcomes", help="Manage desired Outcomes.")
app.add_typer(survey_app, name="survey", help="Import survey responses as measured scores.")
app.add_typer(evidence_app, name="evidence", help="Manage evidence captured from connectors.")
app.add_typer(brief_app, name="brief", help="Render the factual case for a job.")
app.add_typer(decide_app, name="decide", help="Record a decision with its rejected options.")
app.add_typer(roadmap_app, name="roadmap", help="Render a job's outcome roadmap.")
app.add_typer(review_app, name="review", help="Re-examine a past decision against today.")
app.add_typer(bets_app, name="bets", help="Record, list and advance bets.")
app.add_typer(customer_outcomes_app, name="customer-outcomes", help="Manage Customer Outcomes")
app.add_typer(
    interviews_app,
    name="interviews",
    help="Manage research interviews and their quotes.",
)
app.add_typer(
    candidates_app,
    name="candidates",
    help="Review outcome candidates proposed from interview quotes.",
)
app.add_typer(
    solutions_app,
    name="solutions",
    help="Propose and review solutions for underserved outcomes.",
)
app.add_typer(alternatives_app, name="alternatives", help="Record what customers use today.")
app.add_typer(demo_app, name="demo", help="Load a labelled sample workspace on purpose.")
app.add_typer(
    signals_app,
    name="signals",
    help="Read the signal inbox — real changes worth attention.",
)
app.add_typer(
    segments_app,
    name="segments",
    help="Stage 5: segments derived from scored outcomes, never from demographics.",
)
app.add_typer(
    links_app,
    name="links",
    help="Manage typed links between ODI entities.",
)
app.add_typer(data_app, name="data", help="Inspect the local ODI data files.")
app.add_typer(
    studies_app,
    name="studies",
    help="A study is one named pass over a job; opening it again is a new wave.",
)
app.add_typer(
    strategy_app,
    name="strategy",
    help="Stage 6: the innovation path the segments support, with the paths it beat.",
)
app.add_typer(
    themes_app,
    name="themes",
    help="Group desired outcomes into a named theme tree (M2-01).",
)
app.add_typer(
    customer_outcomes_app,
    name="outcomes",
    help="Alias for customer-outcomes.",
    hidden=True,
)


@app.command(name="score")
def score_command(
    importance: float | None = typer.Argument(
        None, min=1.0, max=10.0, help="Importance (with satisfaction) to compute a score"
    ),
    satisfaction: float | None = typer.Argument(
        None, min=1.0, max=10.0, help="Satisfaction (with importance) to compute a score"
    ),
    job: str | None = typer.Option(None, "--job", help="Only outcomes of this Job"),
    unscored: bool = typer.Option(False, "--unscored", help="Only outcomes with no score yet"),
    limit: int | None = typer.Option(None, "--limit", help="Score at most this many outcomes"),
    json_output: bool = typer.Option(False, "--json", help="Emit machine-readable JSON."),
) -> None:
    """Compute an ODI Opportunity Score, or walk many outcomes at the keyboard.

    With two numbers, ``score 8 2`` prints the ODI opportunity score. With no
    numbers, ``score`` opens the scoring pass: one outcome at a time, ``1-10``
    for importance then satisfaction, ``s`` skip, ``u`` undo, ``q`` quit.
    """
    if (importance is None) != (satisfaction is None):
        typer.secho(
            "Error: pass both importance and satisfaction, or neither to open the pass.",
            fg="red",
            err=True,
        )
        raise typer.Exit(code=2)
    if importance is not None and satisfaction is not None:
        score(importance, satisfaction, json_output)
        return
    score_pass(job=job, unscored=unscored, limit=limit, json_output=json_output)


@app.command(name="doctor")
def doctor_command(
    json_output: bool = typer.Option(
        False, "--json", help="Write one JSON object to stdout and nothing else."
    ),
    offline: bool = typer.Option(False, "--offline", help="Skip the network checks."),
    timeout: float = typer.Option(2.0, "--timeout", help="Seconds per network check."),
) -> None:
    """Diagnose why the Studio will not start. Read-only."""
    # Imported here so `agentic-odi --version` never pays for httpx.
    from agentic_odi_cli.doctor import run_cli

    run_cli(json_output=json_output, offline=offline, timeout=timeout)


def _version_callback(ctx: typer.Context, value: bool) -> None:
    if value:
        if ctx.params.get("verbose"):
            typer.echo(version.verbose_summary())
        else:
            typer.echo(version.build_summary())
        raise typer.Exit()


def _startup_auto_update(no_update: bool) -> None:
    """Best-effort background auto-update; never blocks.

    The check runs on a daemon thread, so a malformed ``AGENTIC_ODI_NO_UPDATE``
    cannot fail the command. It is reported once as a warning naming the
    variable and the check is skipped, rather than being swallowed.
    """
    try:
        updated = update.maybe_auto_update(no_update=no_update, now=time.time())
        if updated is not None:
            typer.echo(f"Updated to v{updated} — takes effect next run")
    except Exception as exc:  # noqa: BLE001
        from agentic_odi_core.errors import ConfigurationError

        if isinstance(exc, ConfigurationError):
            logging.getLogger(__name__).warning("%s", exc)
        return None


@app.callback(invoke_without_command=True)
def main(
    ctx: typer.Context,
    version: bool = typer.Option(
        False, "--version", callback=_version_callback, help="Show version"
    ),
    verbose: bool = typer.Option(
        False,
        "--verbose",
        is_eager=True,
        help="Show verbose version information (with --version)",
    ),
    backend: str | None = typer.Option(
        None,
        "--backend",
        help="Backend to use: auto (local, then MCP) | local (SQLite) | mcp (remote server).",
    ),
    db: str | None = typer.Option(
        None, "--db", help="Path to the local SQLite database (local backend)."
    ),
    mcp_url: str | None = typer.Option(None, "--mcp-url", help="MCP server URL (mcp backend)."),
    no_update: bool = typer.Option(False, "--no-update", help="Disable the startup update check"),
) -> None:  # noqa: B008
    # Imported here, not at module load: ``--version`` and ``--help`` must not
    # pull the core domain layer in just to print a string (test_startup_perf).
    from agentic_odi_core.logging import configure_logging

    configure_logging()
    context.set_options(backend=backend, db_path=db, mcp_url=mcp_url)
    if not no_update:
        threading.Thread(target=_startup_auto_update, args=(no_update,), daemon=True).start()

    maybe_run_first_launch(invoked_subcommand=ctx.invoked_subcommand)

    if ctx.invoked_subcommand is None:
        # No subcommand: start the conversational experience when attached to a
        # terminal, otherwise print help so pipes and CI never block on a prompt.
        if sys.stdin.isatty() and sys.stdout.isatty():
            from agentic_odi_cli.chat import ChatConfig, run_chat

            run_chat(ChatConfig.from_env())
        else:
            typer.echo(ctx.get_help())


@app.command(name="chat")
def chat_cmd(
    base_url: str | None = typer.Option(  # noqa: B008
        None,
        "--base-url",
        envvar="AGENTIC_ODI_BASE_URL",
        help="OpenAI-compatible LLM base URL.",
    ),
    model: str | None = typer.Option(  # noqa: B008
        None,
        "--model",
        envvar="AGENTIC_ODI_MODEL",
        help="Model name or alias.",
    ),
    api_key: str | None = typer.Option(  # noqa: B008
        None,
        "--api-key",
        envvar="AGENTIC_ODI_API_KEY",
        help="API key for the LLM endpoint.",
    ),
    mcp_url: str | None = typer.Option(  # noqa: B008
        None,
        "--mcp-url",
        envvar="AGENTIC_ODI_MCP_URL",
        help="Agentic ODI MCP server URL.",
    ),
) -> None:
    """Start an interactive conversation with the ODI assistant (needs the MCP server)."""
    from agentic_odi_cli.chat import ChatConfig, run_chat

    run_chat(
        ChatConfig.from_env(
            base_url=base_url,
            api_key=api_key,
            model=model,
            mcp_url=mcp_url,
        )
    )


def _reexec_current() -> None:
    """Re-exec into the freshly installed binary (POSIX only)."""
    current = paths.current_link()
    binary = current / "odi"
    can_exec = (
        os.name == "posix" and hasattr(os, "execv") and current.is_symlink() and binary.exists()
    )
    if not can_exec:
        typer.echo("Update applied; it will take effect on the next run.")
        return
    argv = sys.argv[1:]
    if "update" in argv:
        argv = argv[: argv.index("update")]
    os.execv(str(binary), [str(binary), *argv])  # nosec B606 - re-execs own verified binary


@app.command(name="schema")
def schema_cmd() -> None:
    """Print the canonical JSON schema for every ODI entity."""
    typer.echo(json.dumps(run_tool("get_odi_schema", {}), indent=2))


@app.command(name="health")
def health_cmd(
    json_output: bool = typer.Option(False, "--json", help="Emit machine-readable JSON."),
) -> None:
    """Check that the ODI store is reachable."""
    result = run_tool("get_health", {})
    parsed = json.loads(result) if isinstance(result, str) else result
    if json_output:
        typer.echo(json.dumps(parsed))
    else:
        typer.echo(f"{parsed['status']}: store {parsed['store']}")
    if parsed.get("status") != "ok":
        raise typer.Exit(code=1)


def _export_payload(job_id: str | None) -> dict[str, Any]:
    if job_id is None:
        jobs = run_tool("get_jobs", {})
    else:
        jobs = [run_tool("get_job", {"job_id": job_id})]
    steps: list[Any] = []
    outcomes: list[Any] = []
    decisions: list[Any] = []
    bets: list[Any] = []
    for job in jobs:
        steps.extend(run_tool("get_job_map", {"job_id": job["id"]}))
        outcomes.extend(run_tool("get_outcomes", {"job_id": job["id"]}))
        decisions.extend(run_tool("list_decisions", {"job_id": job["id"]}))
        bets.extend(run_tool("list_bets", {"job_id": job["id"]}))
    score_histories = [
        {
            "outcome_id": outcome["id"],
            "history": run_tool("get_outcome_history", {"outcome_id": outcome["id"]}),
        }
        for outcome in outcomes
    ]
    scope: dict[str, Any] = {"job_id": job_id} if job_id is not None else {}
    return {
        "format": "agentic-odi-export",
        "version": 1,
        "exported_at": datetime.now(timezone.utc).isoformat(),
        "job_id": job_id,
        "jobs": jobs,
        "steps": steps,
        "outcomes": outcomes,
        "customer_outcomes": run_tool("list_customer_outcomes", scope),
        "evidence": run_tool("list_evidence", scope),
        "decisions": decisions,
        "bets": bets,
        "score_histories": score_histories,
    }


@app.command(name="data-export")
def data_export_cmd(
    job_id: str | None = typer.Option(  # noqa: B008
        None, "--job-id", help="Export only this job and the records beneath it."
    ),
    output: Path | None = typer.Option(  # noqa: B008
        None,
        "--output",
        "-o",
        help="Destination file (default: ./odi-export-<timestamp>.json).",
    ),
) -> None:
    """Write ODI jobs, steps, outcomes, and evidence to a JSON file."""
    payload = _export_payload(job_id)
    path = output or Path(f"odi-export-{datetime.now(timezone.utc):%Y%m%dT%H%M%SZ}.json")
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_text(json.dumps(payload, indent=2), encoding="utf-8")
    typer.echo(f"Exported {len(payload['jobs'])} job(s) to {path}")


@app.command(name="evaluate")
def evaluate_cmd(
    statement: str = typer.Argument(..., help="Outcome statement to check"),
    job_id: str | None = typer.Option(default=None, help="Job to compare against"),
    json_output: bool = typer.Option(False, "--json", help="Emit machine-readable JSON."),
) -> None:
    """Check whether a statement reads as a well-formed ODI desired outcome."""
    args: dict[str, object] = {"statement": statement}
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


@app.command(name="guidelines")
def guidelines_cmd() -> None:
    """Print the ODI framework guidelines."""
    typer.echo(run_tool("get_odi_framework_guidelines", {}))
    typer.echo("\nThe same method as a practitioner works it, stage by stage: docs/method.md.")


capabilities_app = typer.Typer(name="capabilities", help="Inspect the assistant's tool surface.")


@capabilities_app.command(name="tools")
def capabilities_tools() -> None:
    """List tool names only."""
    from agentic_odi_core import TOOL_NAMES

    for name in TOOL_NAMES:
        typer.echo(name)


@capabilities_app.callback(invoke_without_command=True)
def capabilities_cmd(
    ctx: typer.Context,
    json_output: bool = typer.Option(False, "--json", help="Emit machine-readable JSON manifest."),
) -> None:
    """Print what the assistant can do."""
    if ctx.invoked_subcommand is not None:
        return
    from agentic_odi_core import capability_manifest, capability_summary

    if json_output:
        typer.echo(json.dumps(capability_manifest(), indent=2))
    else:
        typer.echo(capability_summary())


register_top(app)
app.add_typer(capabilities_app, name="capabilities")


@app.command(name="spine")
def spine_cmd(
    json_output: bool = typer.Option(False, "--json", help="Emit machine-readable JSON."),
) -> None:
    """Report which stages of the quote-to-measurement spine are implemented.

    Reports the build's actual capability: every stage wired to the local store
    shows as available, and any seam without an implementation still names the
    issue that owns it rather than a fabricated number.
    """
    from agentic_odi_core import build_spine, seam_inventory, spine_summary
    from agentic_odi_core.demo import StoreDemoLoader
    from agentic_odi_core.sqlite_repository import SQLiteRepository

    repo = SQLiteRepository(db_path=context.config().db_path)
    try:
        spine = build_spine(repo)
        demo = StoreDemoLoader(repo)
        inventory = seam_inventory(spine, demo=demo)
        rendered = spine_summary(spine, demo=demo)
    finally:
        repo.close()

    if json_output:
        payload = [
            {
                "id": status.id,
                "available": status.available,
                "owner": {
                    "issue": status.owner.issue,
                    "title": status.owner.title,
                    "issue_title": status.owner.issue_title,
                    "module": status.owner.module,
                },
            }
            for status in inventory
        ]
        typer.echo(json.dumps({"seams": payload}, indent=2))
    else:
        typer.echo(rendered)


@app.command(name="store")
def store_cmd(
    json_output: bool = typer.Option(False, "--json", help="Emit machine-readable JSON."),
) -> None:
    """Report the local store's schema version and whether it is openable.

    Opens the store through the same path every command uses, so a refusal here
    is the refusal a user would hit elsewhere — not a second, softer check.
    """
    from agentic_odi_core.intent_store import CURRENT_SCHEMA_VERSION
    from agentic_odi_core.paths import default_odi_db_path
    from agentic_odi_core.sqlite_repository import SQLiteRepository

    configured_db_path = context.config().db_path
    db_path = configured_db_path if configured_db_path is not None else str(default_odi_db_path())
    try:
        repo = SQLiteRepository(db_path=db_path)
    except Exception as exc:  # noqa: BLE001 - surfaced verbatim, it is the point
        typer.secho(f"Error: {exc}", fg="red", err=True)
        raise typer.Exit(code=1) from exc
    try:
        version = repo.store.schema_version()
    finally:
        repo.close()
    if json_output:
        typer.echo(
            json.dumps(
                {
                    "db_path": db_path,
                    "schema_version": version,
                    "supported_version": CURRENT_SCHEMA_VERSION,
                },
                indent=2,
            )
        )
    else:
        typer.echo(f"store: {db_path}")
        typer.echo(f"schema version: {version} (this build supports {CURRENT_SCHEMA_VERSION})")


app.add_typer(settings_app, name="settings")
app.add_typer(profile_app, name="profile")
app.command(name="setup", help="Configure product baseline interactively.")(setup_wizard)


@app.command(name="summary")
def summary(
    job_id: str = typer.Argument(..., help="Job ID"),
    top: int = typer.Option(5, "--top", min=0, help="How many underserved outcomes to show."),
    json_output: bool = typer.Option(False, "--json", help="Emit machine-readable JSON."),
) -> None:
    """Summarize a Job's map coverage and its biggest opportunities."""
    job = run_tool("get_job", {"job_id": job_id})
    steps = run_tool("get_job_map", {"job_id": job_id})
    outcomes = run_tool("get_outcomes", {"job_id": job_id})
    typer.echo(
        render_job_summary(
            job if isinstance(job, dict) else {},
            steps if isinstance(steps, list) else [],
            outcomes if isinstance(outcomes, list) else [],
            top=top,
            as_json=json_output,
        )
    )


@app.command(name="stats")
def stats_cmd(
    json_output: bool = typer.Option(False, "--json", help="Emit machine-readable JSON."),
    reset: bool = typer.Option(False, "--reset", help="Start the measurement over."),
    yes: bool = typer.Option(False, "--yes", "-y", help="Answer the confirmation yes."),
) -> None:
    """Print the onboarding funnel this machine counted, and the step between each pair.

    Five counters — launch, first message, first outcome, first score, return —
    read from the same event log as the records. Nothing here reaches the
    network. The reset appends a marker; the events it supersedes stay in the log.
    """
    from agentic_odi_core.funnel import adjacent_conversions, count_reset, read_counts
    from agentic_odi_core.sqlite_repository import SQLiteRepository

    if context.selected_backend() == "mcp":
        typer.echo(
            "The funnel is counted in the local event log, which the mcp backend does not have. "
            "Run this with --backend local (or --backend auto)."
        )
        raise typer.Exit(code=1)

    if reset and not yes:
        typer.confirm(
            "Restart the funnel measurement? The counters go to zero and the events stay.",
            abort=True,
        )

    repository = SQLiteRepository(db_path=context.config().db_path)
    try:
        if reset:
            count_reset(repository)
        counts = read_counts(repository)
        typer.echo(render_funnel_summary(counts, adjacent_conversions(counts), as_json=json_output))
    finally:
        repository.close()


@app.command(name="version")
def version_cmd(
    verbose: bool = typer.Option(
        False,
        "--verbose",
        "-v",
        help="Show verbose version information (including build metadata).",
    ),
) -> None:
    """Show CLI version."""
    if verbose:
        typer.echo(version.verbose_summary())
    else:
        typer.echo(version.build_summary())


@app.command(name="wizard")
def wizard() -> None:
    """Interactive entity creation wizard to guide setup of a Job, Steps, and Outcomes."""
    from agentic_odi_core import compute_opportunity_score

    typer.echo("Welcome to the Agentic ODI Entity Creation Wizard!\n")

    # 1. Job details
    job_name = typer.prompt("Job name", default="My New Job").strip()
    while not job_name:
        typer.echo("Job name cannot be empty.")
        job_name = typer.prompt("Job name", default="My New Job").strip()

    job_description = typer.prompt("Job description", default="").strip()

    # 2. Steps
    steps: list[dict[str, Any]] = []
    typer.echo("\n--- Add Job Steps ---")
    step_count = 1
    while True:
        step_name = typer.prompt("Step name", default=f"Step {step_count}").strip()
        while not step_name:
            typer.echo("Step name cannot be empty.")
            step_name = typer.prompt("Step name", default=f"Step {step_count}").strip()

        while True:
            raw_order = typer.prompt("Step order (int)", default=str(step_count))
            try:
                step_order = int(raw_order)
                break
            except ValueError:
                typer.echo("Please enter a valid integer for step order.")

        steps.append({"name": step_name, "order": step_order})
        step_count += 1

        if not typer.confirm("Add another step?", default=False):
            break

    # 3. Customer Outcomes
    outcomes: list[dict[str, Any]] = []
    typer.echo("\n--- Add Customer Outcomes ---")
    outcome_count = 1
    while True:
        statement = typer.prompt(
            "Outcome statement", default="Minimize time to complete job"
        ).strip()
        while not statement:
            typer.echo("Outcome statement cannot be empty.")
            statement = typer.prompt(
                "Outcome statement", default="Minimize time to complete job"
            ).strip()

        direction = typer.prompt("Direction (minimize/maximize)", default="minimize").strip()
        if direction not in ("minimize", "maximize"):
            direction = "minimize"

        unit_of_measure = typer.prompt("Unit of measure", default="time").strip() or "time"
        object_of_control = (
            typer.prompt("Object of control", default="job execution").strip() or "job execution"
        )

        while True:
            raw_imp = typer.prompt("Outcome importance", default="8.0")
            try:
                importance = float(raw_imp)
                if 1.0 <= importance <= 10.0:
                    break
                typer.echo("Importance score must be between 1.0 and 10.0.")
            except ValueError:
                typer.echo("Please enter a valid number for importance.")

        while True:
            raw_sat = typer.prompt("Outcome satisfaction", default="3.0")
            try:
                satisfaction = float(raw_sat)
                if 1.0 <= satisfaction <= 10.0:
                    break
                typer.echo("Satisfaction score must be between 1.0 and 10.0.")
            except ValueError:
                typer.echo("Please enter a valid number for satisfaction.")

        opp_score = compute_opportunity_score(importance, satisfaction)
        typer.echo(f"Opportunity score: {opp_score:.2f}")

        category = typer.prompt("Business impact category", default="cost_reduction").strip()
        business_statement = (
            typer.prompt("Business value statement", default="Reduces operational overhead").strip()
            or "Reduces operational overhead"
        )

        outcomes.append(
            {
                "statement": statement,
                "direction": direction,
                "unit_of_measure": unit_of_measure,
                "object_of_control": object_of_control,
                "importance": importance,
                "satisfaction": satisfaction,
                "opportunity_score": opp_score,
                "category": category,
                "business_statement": business_statement,
                "step_index": 0 if steps else None,
            }
        )
        outcome_count += 1

        if not typer.confirm("Add another outcome?", default=False):
            break

    # 4. Summary
    typer.echo("\n--- Summary ---")
    typer.echo(f"Job Name: {job_name}")
    if job_description:
        typer.echo(f"Job Description: {job_description}")
    typer.echo("\nSteps:")
    for s in steps:
        typer.echo(f"  - Order {s['order']}: {s['name']}")
    typer.echo("\nCustomer Outcomes:")
    for o in outcomes:
        typer.echo(
            f"  - {o['statement']} (Importance: {o['importance']}, Satisfaction: {o['satisfaction']}, Opportunity Score: {o['opportunity_score']:.2f})"
        )

    # 5. Confirmation & Persistence
    if typer.confirm("Commit this job to the store?", default=True):
        job_args: dict[str, Any] = {"name": job_name}
        if job_description:
            job_args["description"] = job_description
        created_job = run_tool("add_job", job_args)
        job_id = created_job["id"]

        created_customer_outcome_ids: list[str] = []
        for o in outcomes:
            outcome_args: dict[str, Any] = {
                "job_id": job_id,
                "customer_value": {
                    "direction": o["direction"],
                    "unit_of_measure": o["unit_of_measure"],
                    "object_of_control": o["object_of_control"],
                    "statement": o["statement"],
                    "importance": o["importance"],
                    "satisfaction": o["satisfaction"],
                },
                "business_value": {
                    "category": o["category"],
                    "statement": o["business_statement"],
                },
            }
            created_customer_outcome = run_tool("add_customer_outcome", outcome_args)
            created_customer_outcome_ids.append(created_customer_outcome["id"])

        created_step_ids: list[str] = []
        for s in steps:
            created_step = run_tool(
                "add_step", {"job_id": job_id, "name": s["name"], "order": s["order"]}
            )
            created_step_ids.append(created_step["id"])

        for index, outcome in enumerate(outcomes):
            step_index = outcome["step_index"]
            if step_index is not None and step_index < len(created_step_ids):
                run_tool(
                    "update_customer_outcome",
                    {
                        "outcome_id": created_customer_outcome_ids[index],
                        "step_id": created_step_ids[step_index],
                    },
                )

        typer.echo(
            f"\nSuccessfully created Job {job_id} with {len(steps)} step(s) and {len(outcomes)} outcome(s)."
        )
    else:
        typer.echo("\nWizard cancelled. Job was not committed.")


@app.command(name="update")
def update_cmd(
    check: bool = False,
    force: bool = False,
    version: str | None = None,
    now: bool = False,
) -> None:
    """Check for or apply CLI updates."""
    if check:
        latest = update.latest_release(__version__)
        if latest is None:
            typer.echo(f"Already up to date (v{__version__}).")
        else:
            typer.echo(f"Update available: v{latest} - run 'odi update' to install.")
        return

    if not paths.is_frozen():
        typer.echo("This is a source install; use your package manager to update.")
        return

    target = version.lstrip("v") if version else update.latest_release(__version__)
    if target is None:
        if force:
            target = __version__
        else:
            typer.echo(f"Already up to date (v{__version__}).")
            return

    try:
        with tempfile.TemporaryDirectory(prefix="odi-update-") as tmp:
            archive = update.download(target, Path(tmp))
            digest = hashlib.sha256(archive.read_bytes()).hexdigest()
            update.perform_update(target, archive, digest, paths.install_root())
    except Exception as exc:  # noqa: BLE001
        typer.echo(f"Update failed: {exc}", err=True)
        raise typer.Exit(code=1) from exc

    typer.echo(f"Updated to v{target}")
    if now:
        _reexec_current()


if __name__ == "__main__":
    app()


@app.command("backup")
def backup_cmd(
    db_path: str | None = typer.Option(  # noqa: B008
        None, "--db", help="Database to snapshot (default: the local store)."
    ),
) -> None:
    """Write a verified snapshot of the local database."""
    from agentic_odi_core.recovery import backup_database

    path = db_path or context.config().db_path or _default_db_path()
    try:
        out = backup_database(path)
    except (OSError, RuntimeError) as exc:
        typer.echo(f"Backup failed: {exc}", err=True)
        raise typer.Exit(code=1) from exc
    typer.echo(f"Backup written: {out}")


@app.command("restore")
def restore_cmd(
    backup_file: str = typer.Argument(..., help="Snapshot to restore from."),
    db_path: str | None = typer.Option(  # noqa: B008
        None, "--db", help="Database to replace (default: the local store)."
    ),
) -> None:
    """Restore a verified backup, keeping the current file as .pre-restore."""
    from agentic_odi_core.recovery import restore_database

    path = db_path or context.config().db_path or _default_db_path()
    try:
        safety = restore_database(backup_file, path)
    except (OSError, ValueError) as exc:
        typer.echo(f"Restore failed: {exc}", err=True)
        raise typer.Exit(code=1) from exc
    typer.echo(f"Restored. Previous file kept as {safety}")


def _default_db_path() -> str:
    return os.path.expanduser("~/.agentic-odi/odi.db")
