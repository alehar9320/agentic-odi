"""``odi demo`` — load a labelled sample workspace on purpose.

The demo is the only way a prospective user sees a filled canvas before they
have research of their own. It is deliberately additive: loading never clears
or overwrites the user's own rows, and every row it writes carries
``origin="demo"`` so the sample can never be mistaken for real data.
"""

from __future__ import annotations

import json

import typer

from agentic_odi_cli import context

demo_app = typer.Typer(help="Load a labelled sample workspace you can see without doing research.")


@demo_app.command("load")
def load(
    db: str | None = typer.Option(None, "--db", help="Path to the local store to fill."),
    name: str = typer.Option("demo", help="The demo workspace name."),
    json_output: bool = typer.Option(False, "--json", help="Emit machine-readable JSON."),
) -> None:
    """Fill a store with the labelled sample corpus; a second load is a no-op."""
    from agentic_odi_core.demo import load_demo
    from agentic_odi_core.sqlite_repository import SQLiteRepository

    repo = SQLiteRepository(db_path=db or context.config().db_path)
    try:
        result = load_demo(repo, name=name)
    finally:
        repo.commit()
        repo.close()

    payload = {
        "job_id": result.job_id,
        "jobs": result.jobs,
        "steps": result.steps,
        "outcomes": result.outcomes,
        "evidence": result.evidence,
        "origin": "demo",
    }
    if json_output:
        typer.echo(json.dumps(payload, indent=2))
    elif result.jobs + result.steps + result.outcomes + result.evidence == 0:
        # An insert-only load of an already-filled workspace adds nothing, so do
        # not say "Loaded" with zeros: name what happened instead.
        typer.echo("The labelled demo workspace is already loaded; nothing was added.")
        typer.echo(f"job_id: {result.job_id}   (existing rows were left untouched)")
    else:
        typer.echo(
            "Loaded the labelled demo workspace "
            f"({result.jobs} job, {result.steps} steps, "
            f"{result.outcomes} outcomes, {result.evidence} evidence rows)."
        )
        typer.echo(f'job_id: {result.job_id}   (inserted rows carry origin="demo")')


@demo_app.command("clear")
def clear(
    db: str | None = typer.Option(None, "--db", help="Path to the local store to clear."),
    yes: bool = typer.Option(False, "--yes", help="Confirm removal without a prompt."),
) -> None:
    """Remove only the rows tagged ``origin="demo"``; user rows are untouched."""
    from agentic_odi_core.sqlite_repository import SQLiteRepository

    if not yes:
        typer.confirm('Remove every row tagged origin="demo"?', abort=True)

    repo = SQLiteRepository(db_path=db or context.config().db_path)
    removed = 0
    try:
        demo_job_ids = {job.id for job in repo.jobs.values() if job.origin == "demo"}
        demo_step_ids = {step.id for step in repo.steps.values() if step.origin == "demo"}
        demo_outcome_ids = {
            outcome.id for outcome in repo.outcomes.values() if outcome.origin == "demo"
        }
        demo_interview_ids = {
            interview.id
            for interview in repo.interviews.values()
            if getattr(interview, "origin", None) == "demo"
        }

        def _references_demo(row: object) -> bool:
            return getattr(row, "job_id", None) in demo_job_ids or (
                getattr(row, "step_id", None) in demo_step_ids
            )

        blockers: list[str] = []
        for step in repo.steps.values():
            if step.origin != "demo" and step.job_id in demo_job_ids:
                blockers.append(f"step {step.id}")
        for outcome in repo.outcomes.values():
            if outcome.origin != "demo" and _references_demo(outcome):
                blockers.append(f"outcome {outcome.id}")
        for label, rows in (
            ("customer outcome", repo.customer_outcomes.values()),
            ("extracted candidate", repo.extracted_candidates.values()),
        ):
            for row in rows:
                if getattr(row, "origin", None) != "demo" and _references_demo(row):
                    blockers.append(f"{label} {row.id}")
        for alternative in repo.alternatives.values():
            if getattr(alternative, "origin", None) != "demo" and (
                alternative.job_id in demo_job_ids
            ):
                blockers.append(f"alternative {alternative.id}")
        for interview in repo.interviews.values():
            if getattr(interview, "origin", None) != "demo" and (interview.job_id in demo_job_ids):
                blockers.append(f"interview {interview.id}")
        for quote in repo.quotes.values():
            if getattr(quote, "origin", None) != "demo" and (
                quote.interview_id in demo_interview_ids
            ):
                blockers.append(f"quote {quote.id}")
        for candidate in repo.outcome_candidates.values():
            if getattr(candidate, "origin", None) != "demo" and (
                candidate.interview_id in demo_interview_ids
            ):
                blockers.append(f"outcome candidate {candidate.id}")
        for evidence in repo.evidence.values():
            if evidence.origin != "demo" and (
                evidence.job_id in demo_job_ids
                or evidence.step_id in demo_step_ids
                or evidence.outcome_id in demo_outcome_ids
            ):
                blockers.append(f"evidence {evidence.id}")
        if blockers:
            shown = ", ".join(blockers[:10])
            if len(blockers) > 10:
                shown += ", ..."
            typer.echo(
                f"Error: {len(blockers)} of your own row(s) reference the demo workspace, "
                f"so nothing was removed. Move or delete them first: {shown}",
                err=True,
            )
            raise typer.Exit(code=1)

        for outcome in list(repo.outcomes.values()):
            if outcome.origin == "demo":
                repo.delete_outcome(outcome.id)
                removed += 1
        for evidence in list(repo.evidence.values()):
            if evidence.origin == "demo":
                repo.delete_evidence(evidence.id)
                removed += 1
        for step in list(repo.steps.values()):
            if step.origin == "demo":
                repo.delete_step(step.id)
                removed += 1
        for job in list(repo.jobs.values()):
            if job.origin == "demo":
                repo.delete_job(job.id)
                removed += 1
    finally:
        repo.commit()
        repo.close()
    typer.echo(f"Removed {removed} demo rows. Your own rows were left untouched.")


__all__ = ["demo_app"]
