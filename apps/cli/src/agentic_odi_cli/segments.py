"""Outcome-based market segments (Stage 5).

A segment is a group of people plus the functional job they are trying to do,
derived from scored outcomes on a job map. Demographics are never an input: if
it is not visible in an outcome, it is not in a segment.
"""

from __future__ import annotations

import typer

from agentic_odi_cli.backend import run_tool
from agentic_odi_cli.render import render_segment, render_segment_list

segments_app = typer.Typer(help="Segments derived from outcomes, never from demographics.")

JSON_OPTION = typer.Option(False, "--json", help="Emit machine-readable JSON.")


@segments_app.command("list")
def list_segments(
    job_id: str = typer.Option(None, "--job", help="Limit to one job"),
    json_output: bool = JSON_OPTION,
) -> None:
    """List stored segments with each verdict and its confidence."""
    args: dict[str, object] = {}
    if job_id is not None:
        args["job_id"] = job_id
    typer.echo(render_segment_list(run_tool("get_segments", args), as_json=json_output))


@segments_app.command("show")
def show_segment(
    segment_id: str = typer.Argument(..., help="Segment ID"),
    job_id: str = typer.Option(None, "--job", help="Narrow the search to one job"),
    json_output: bool = JSON_OPTION,
) -> None:
    """Show one segment: its people, its evidence, and why it got its verdict."""
    args: dict[str, object] = {}
    if job_id is not None:
        args["job_id"] = job_id
    segments = run_tool("get_segments", args)
    segment = next((item for item in segments if item.get("id") == segment_id), None)
    if segment is None:
        raise typer.BadParameter(f"Segment not found: {segment_id}")
    typer.echo(render_segment(segment, as_json=json_output))


@segments_app.command("run")
def run_segmentation(
    job_id: str = typer.Option(None, "--job", help="Segment one job instead of every job"),
    people: str = typer.Option(
        None, "--people", help="The group in their own words, when they have said them"
    ),
    json_output: bool = JSON_OPTION,
) -> None:
    """Cluster scored outcomes into segments and store what the clustering found."""
    args: dict[str, object] = {}
    if job_id is not None:
        args["job_id"] = job_id
    if people is not None:
        args["people"] = people
    typer.echo(render_segment_list(run_tool("segment_market", args), as_json=json_output))


@segments_app.command("accept")
def accept_segment(
    job_id: str = typer.Option(..., "--job", help="Job the candidate belongs to"),
    fingerprint: str = typer.Option(..., "--fingerprint", help="Candidate fingerprint from run"),
    name: str = typer.Option(None, "--name", help="Name for the accepted segment"),
    criterion: str = typer.Option(None, "--criterion", help="Grouping criterion in their words"),
    json_output: bool = JSON_OPTION,
) -> None:
    """Accept a suggested segment candidate and store it as a segment."""
    args: dict[str, object] = {"job_id": job_id, "fingerprint": fingerprint}
    if name is not None:
        args["name"] = name
    if criterion is not None:
        args["criterion"] = criterion
    typer.echo(render_segment(run_tool("accept_segment_candidate", args), as_json=json_output))


@segments_app.command("profile")
def profile_segment(
    segment_id: str = typer.Argument(..., help="Segment ID"),
    json_output: bool = JSON_OPTION,
) -> None:
    """Show a segment's servability profile: underserved kept separate from overserved."""
    profile = run_tool("get_segment_profile", {"segment_id": segment_id})
    if json_output:
        typer.echo(render_segment(profile, as_json=True))
        return
    lines = [
        f"Segment: {profile.get('segment_name', '')} ({profile.get('segment_id', '')})",
        "Members: "
        f"{profile.get('measured_count', 0)} measured of {profile.get('total_members', 0)}"
        f" ({profile.get('underserved_count', 0)} underserved,"
        f" {profile.get('appropriate_count', 0)} appropriate,"
        f" {profile.get('overserved_count', 0)} overserved,"
        f" {profile.get('unscored_count', 0)} unscored,"
        f" {profile.get('missing_count', 0)} missing)",
    ]
    for entry in profile.get("top_underserved") or []:
        lines.append(f"Underserved: {entry.get('statement', '')} (score {entry.get('score')})")
    for entry in profile.get("top_overserved") or []:
        lines.append(f"Overserved: {entry.get('statement', '')} (score {entry.get('score')})")
    for gap in profile.get("gaps") or []:
        lines.append(f"Gap: {gap}")
    typer.echo("\n".join(lines))


@segments_app.command("strategy")
def choose_segment_strategy(
    segment_id: str = typer.Argument(..., help="Segment ID"),
    kind: str = typer.Option(..., "--kind", help="differentiated, disruptive, or new_market"),
    rationale: str = typer.Option(..., "--rationale", help="Why this path, in one claim"),
    expected_effect: str = typer.Option(
        ..., "--expected-effect", help="What success would look like"
    ),
    rejected: list[str] = typer.Option(  # noqa: B008
        None, "--rejected", help="A rejected path as kind=why; repeat for each path"
    ),
    json_output: bool = JSON_OPTION,
) -> None:
    """Record a strategy for a segment, with the paths it was chosen over."""
    rejected_paths = []
    for item in rejected or []:
        rejected_kind, separator, why = item.partition("=")
        if not separator or not rejected_kind.strip() or not why.strip():
            raise typer.BadParameter(f"--rejected must be kind=why, got: {item}")
        rejected_paths.append({"kind": rejected_kind.strip(), "why": why.strip()})
    strategy = run_tool(
        "choose_strategy",
        {
            "segment_id": segment_id,
            "kind": kind,
            "rationale": rationale,
            "expected_effect": expected_effect,
            "rejected": rejected_paths,
        },
    )
    if json_output:
        typer.echo(render_segment(strategy, as_json=True))
        return
    typer.echo(
        f"Strategy {strategy.get('id', '')} ({strategy.get('kind', '')})"
        f" for segment {segment_id}: {strategy.get('thesis', '')}"
    )


@segments_app.command("strategies")
def list_segment_strategies(
    segment_id: str = typer.Option(None, "--segment", help="Limit to one segment"),
    json_output: bool = JSON_OPTION,
) -> None:
    """List recorded strategies, optionally for one segment."""
    args: dict[str, object] = {}
    if segment_id is not None:
        args["segment_id"] = segment_id
    strategies = run_tool("list_strategies", args)
    if json_output:
        typer.echo(render_segment(strategies, as_json=True))
        return
    for strategy in strategies or []:
        typer.echo(
            f"{strategy.get('id', '')} ({strategy.get('kind', '')})"
            f" segment {strategy.get('segment_id', '')}: {strategy.get('thesis', '')}"
        )
