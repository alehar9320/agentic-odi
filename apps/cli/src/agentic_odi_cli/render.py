"""Rendering helpers: human-readable by default, JSON on request.

Every renderer takes ``as_json`` so the same command can serve a person at a
terminal and a script piping into ``jq`` without a second code path.
"""

from __future__ import annotations

import json
import textwrap
from datetime import datetime, timezone
from typing import Any

_STATEMENT_WIDTH = 60
_REASON_WIDTH = 80


def _json(payload: Any) -> str:
    if isinstance(payload, str):
        try:
            payload = json.loads(payload)
        except json.JSONDecodeError:
            return payload
    return json.dumps(payload, indent=2, ensure_ascii=False)


def _truncate(text: str, width: int = _STATEMENT_WIDTH) -> str:
    return text if len(text) <= width else text[: width - 1] + "…"


def _num(value: Any) -> str:
    """Render numeric scores to two decimals; pass anything else through."""
    if isinstance(value, bool):
        return str(value)
    if isinstance(value, (int, float)):
        return f"{value:.2f}"
    return str(value)


def _block(rows: list[tuple[str, Any]]) -> str:
    """Render label/value pairs as an aligned block."""
    width = max(len(label) for label, _ in rows)
    return "\n".join(f"{label.ljust(width)}  {value}" for label, value in rows)


def _note_cell(note: Any) -> str:
    """Flatten a note to a single line so it cannot break an aligned block or row.

    The note is free text; a newline in it would otherwise split a value across
    lines and misalign the surrounding output.
    """
    if not note:
        return ""
    return " ".join(str(note).split())


def _table(headers: tuple[str, ...], rows: list[tuple[str, ...]], *, empty: str) -> str:
    """Render rows under headers, or ``empty`` when there is nothing to show."""
    if not rows:
        return empty
    widths = [max(len(headers[i]), *(len(row[i]) for row in rows)) for i in range(len(headers))]
    lines = ["  ".join(headers[i].ljust(widths[i]) for i in range(len(headers)))]
    lines.append("  ".join("-" * widths[i] for i in range(len(headers))))
    lines.extend("  ".join(row[i].ljust(widths[i]) for i in range(len(headers))) for row in rows)
    return "\n".join(lines)


def render_job(job: Any, *, as_json: bool) -> str:
    """Render one Job as a labelled block or JSON."""
    if not isinstance(job, dict):
        return _json(job) if as_json else str(job)
    if as_json:
        return _json(job)
    return _block(
        [
            ("id", job.get("id", "")),
            ("name", job.get("name", "")),
            ("description", job.get("description") or ""),
        ]
    )


def render_job_list(jobs: Any, *, as_json: bool) -> str:
    """Render a Job list as an aligned table or JSON."""
    if not isinstance(jobs, list):
        return _json(jobs) if as_json else str(jobs)
    if as_json:
        return _json(jobs)
    return _table(
        ("id", "name", "description"),
        [
            (
                str(job.get("id", "")),
                _truncate(str(job.get("name", ""))),
                _truncate(str(job.get("description") or "")),
            )
            for job in jobs
        ],
        empty="No jobs found.",
    )


def render_customer_outcome(outcome: Any, *, as_json: bool) -> str:
    """Render one Customer Outcome as a labelled block or JSON."""
    if not isinstance(outcome, dict):
        return _json(outcome) if as_json else str(outcome)
    if as_json:
        return _json(outcome)

    customer = outcome.get("customer_value", {})
    business = outcome.get("business_value", {})
    rows = [
        ("id", outcome.get("id", "")),
        ("job_id", outcome.get("job_id", "")),
        ("statement", customer.get("statement", "")),
        ("direction", customer.get("direction", "")),
        ("unit", customer.get("unit_of_measure", "")),
        ("object", customer.get("object_of_control", "")),
        ("importance", _num(customer.get("importance", ""))),
        ("satisfaction", _num(customer.get("satisfaction", ""))),
        (
            "opportunity",
            _num(outcome.get("opportunity_score", customer.get("opportunity_score", ""))),
        ),
        ("category", business.get("category", "")),
        ("business", business.get("statement", "")),
    ]
    width = max(len(label) for label, _ in rows)
    return "\n".join(f"{label.ljust(width)}  {value}" for label, value in rows)


def render_customer_outcome_list(outcomes: Any, *, as_json: bool) -> str:
    """Render a Customer Outcome list as an aligned table or JSON."""
    if not isinstance(outcomes, list):
        return _json(outcomes) if as_json else str(outcomes)
    if as_json:
        return _json(outcomes)
    if not outcomes:
        return "No customer outcomes found."

    headers = ("id", "statement", "importance", "satisfaction", "opportunity")
    rows = [
        (
            str(item.get("id", "")),
            _truncate(str(item.get("customer_value", {}).get("statement", ""))),
            _num(item.get("customer_value", {}).get("importance", "")),
            _num(item.get("customer_value", {}).get("satisfaction", "")),
            _num(item.get("opportunity_score", "")),
        )
        for item in outcomes
    ]
    widths = [max(len(headers[i]), *(len(row[i]) for row in rows)) for i in range(len(headers))]
    lines = ["  ".join(headers[i].ljust(widths[i]) for i in range(len(headers)))]
    lines.append("  ".join("-" * widths[i] for i in range(len(headers))))
    lines.extend("  ".join(row[i].ljust(widths[i]) for i in range(len(headers))) for row in rows)
    return "\n".join(lines)


def render_step(step: Any, *, as_json: bool) -> str:
    """Render one Job-map Step as a labelled block or JSON."""
    if not isinstance(step, dict):
        return _json(step) if as_json else str(step)
    if as_json:
        return _json(step)
    return _block(
        [
            ("id", step.get("id", "")),
            ("job_id", step.get("job_id", "")),
            ("order", step.get("order", "")),
            ("name", step.get("name", "")),
        ]
    )


def render_step_list(steps: Any, *, as_json: bool) -> str:
    """Render a Job map as an ordered table or JSON."""
    if not isinstance(steps, list):
        return _json(steps) if as_json else str(steps)
    if as_json:
        return _json(steps)
    return _table(
        ("order", "id", "name"),
        [
            (
                str(step.get("order", "")),
                str(step.get("id", "")),
                _truncate(str(step.get("name", ""))),
            )
            for step in steps
        ],
        empty="No steps found.",
    )


def _sample_label(outcome: dict[str, Any]) -> str:
    """Describe how many people stand behind a score, and how it was obtained.

    An estimate, or a score with no recorded sample, reads as ``est.`` — never
    as a fabricated ``n``. A recorded sample shows both counts when they differ,
    so a thin dimension is visible rather than averaged away.
    """
    importance_n = outcome.get("importance_n")
    satisfaction_n = outcome.get("satisfaction_n")
    # Outcomes store the method as ``score_method``; snapshots as ``method``.
    method = outcome.get("score_method") or outcome.get("method") or "estimate"
    if method == "estimate" or (importance_n is None and satisfaction_n is None):
        return "est."
    if importance_n == satisfaction_n:
        return f"n={importance_n} ({method})"
    return f"n={importance_n or '?'}/{satisfaction_n or '?'} ({method})"


def _advisory_line(outcome: dict[str, Any]) -> str | None:
    """The M2-14 below-threshold advisory for an outcome mapping, or ``None``.

    Reads the same fields the sample label does and calls the core's single
    advisory implementation, so the CLI, the landscape and the brief word the
    warning identically. It never invents a count for an estimate or an unknown
    sample; those produce no advisory.
    """
    from agentic_odi_core.evaluation import advisory_for

    advisory = advisory_for(
        method=outcome.get("score_method") or outcome.get("method") or "estimate",
        importance_n=outcome.get("importance_n"),
        satisfaction_n=outcome.get("satisfaction_n"),
        opportunity_score=outcome.get("opportunity_score"),
    )
    return advisory.message if advisory else None


def render_interval_provenance(interval: Any, *, as_json: bool = False) -> str:
    """Render a stored band and its provenance, or the no-band reason (B3.2).

    A ``None`` band is *no band* — an estimate or an unscored outcome — and is
    said so explicitly rather than shown as a zero-width band. A stored band
    names the sample, seed and confidence level it was computed with, and is
    marked ``stale`` when a later snapshot moved the score it came from, so a
    band is never presented as current when it is not.
    """
    if as_json:
        return _json(interval)
    if not isinstance(interval, dict):
        return str(interval)
    band = interval.get("band")
    if not band:
        return "band  none (no band recorded; an estimate or an unscored outcome)"
    low = band.get("low")
    high = band.get("high")
    seed = band.get("seed")
    seed_label = "unrecorded" if seed is None else str(seed)
    confidence = band.get("confidence_level")
    confidence_label = f"{confidence:.2f}" if isinstance(confidence, (int, float)) else "unrecorded"
    return _block(
        [
            ("band", f"[{low}–{high}]" if low != high else f"±0 ({low})"),
            ("band n", str(band.get("n"))),
            ("band method", str(band.get("method") or "unrecorded")),
            ("band confidence", confidence_label),
            ("band seed", seed_label),
            ("band computed", str(band.get("computed_at") or "unrecorded")),
            ("band stale", "yes" if band.get("stale") else "no"),
        ]
    )


def render_outcome(
    outcome: Any,
    *,
    as_json: bool,
    latest_note: str | None = None,
    interval: Any = None,
) -> str:
    """Render one desired Outcome as a labelled block or JSON.

    ``latest_note`` is the reason recorded with the most recent accepted score
    change. It is snapshot metadata, not an Outcome field, so it is shown as a
    separate line and omitted entirely when empty — an absent reason renders
    nothing rather than a placeholder. ``interval`` is the stored band and its
    provenance; a no-band outcome renders an explicit "no band" line so the
    absence of a band is visible rather than left to inference.
    """
    if not isinstance(outcome, dict):
        return _json(outcome) if as_json else str(outcome)
    if as_json:
        return _json(outcome)
    rows = [
        ("id", outcome.get("id", "")),
        ("job_id", outcome.get("job_id", "")),
        ("step_id", outcome.get("step_id") or ""),
        ("statement", outcome.get("statement", "")),
        ("importance", _num(outcome.get("importance", ""))),
        ("satisfaction", _num(outcome.get("satisfaction", ""))),
        ("opportunity", _num(outcome.get("opportunity_score", ""))),
        ("sample", _sample_label(outcome)),
    ]
    advisory = _advisory_line(outcome)
    if advisory:
        rows.append(("advisory", advisory))
    if latest_note:
        note_line = _note_cell(latest_note)
        if note_line:
            rows.append(("note", note_line))
    block = _block(rows)
    if interval is not None:
        block = f"{block}\n{render_interval_provenance(interval)}"
    return block


JOB_MAP_STAGES = 8


def _stage_number(step: dict[str, Any]) -> int | None:
    try:
        order = int(step.get("order", 0))
    except (TypeError, ValueError):
        return None
    return order if 1 <= order <= JOB_MAP_STAGES else None


def render_job_summary(
    job: dict[str, Any],
    steps: list[dict[str, Any]],
    outcomes: list[dict[str, Any]],
    *,
    top: int = 5,
    as_json: bool = False,
) -> str:
    """Summarize a Job: its map coverage and the outcomes worth acting on."""
    covered = sorted({stage for step in steps if (stage := _stage_number(step)) is not None})
    missing = [stage for stage in range(1, JOB_MAP_STAGES + 1) if stage not in covered]
    scored = [item for item in outcomes if isinstance(item.get("opportunity_score"), (int, float))]
    ranked = sorted(scored, key=lambda item: item["opportunity_score"], reverse=True)
    underserved_all = [item for item in ranked if item["opportunity_score"] > 10]
    underserved = underserved_all[: max(top, 0)]

    if as_json:
        return _json(
            {
                "job": job,
                "step_count": len(steps),
                "outcome_count": len(outcomes),
                "underserved_count": len(underserved_all),
                "underserved": underserved,
                "phase_coverage": {"covered": covered, "missing": missing},
            }
        )

    lines = [
        _block(
            [
                ("job", f"{job.get('name', '')} ({job.get('id', '')})"),
                ("description", job.get("description") or "—"),
                (
                    "job map",
                    f"{len(covered)} of {JOB_MAP_STAGES} phases"
                    + (
                        f" (missing {', '.join(str(stage) for stage in missing)})"
                        if missing
                        else ""
                    ),
                ),
                ("outcomes", f"{len(outcomes)} captured, {len(underserved_all)} underserved"),
            ]
        )
    ]
    if underserved:
        lines.append("")
        lines.append("Biggest opportunities:")
        lines.append(
            _table(
                ("statement", "score"),
                [
                    (_truncate(str(item.get("statement", ""))), _num(item["opportunity_score"]))
                    for item in underserved
                ],
                empty="No outcome scores above 10 yet.",
            )
        )
    elif underserved_all:
        lines.append("")
        lines.append(
            f"{len(underserved_all)} underserved outcome(s) score above 10; showing 0 (--top 0)."
        )
    else:
        lines.append("")
        lines.append("No outcome scores above 10 yet.")
    return "\n".join(lines)


def render_outcome_list(outcomes: Any, *, as_json: bool) -> str:
    """Render desired Outcomes as an aligned table or JSON."""
    if not isinstance(outcomes, list):
        return _json(outcomes) if as_json else str(outcomes)
    if as_json:
        return _json(outcomes)
    return _table(
        ("id", "statement", "importance", "satisfaction", "opportunity"),
        [
            (
                str(item.get("id", "")),
                _truncate(str(item.get("statement", ""))),
                _num(item.get("importance", "")),
                _num(item.get("satisfaction", "")),
                _num(item.get("opportunity_score", "")),
            )
            for item in outcomes
        ],
        empty="No outcomes found.",
    )


def render_search(result: dict[str, Any], *, as_json: bool, theme_names: dict[str, str]) -> str:
    """Render a search_outcomes reply: the page, its total, and the facet counts."""
    if as_json:
        return _json(result)
    items = result.get("items", [])
    total = result.get("total", len(items))
    lines = [
        (
            "Nothing matches these filters — widen them or clear one and search again."
            if total == 0
            else f"{total} outcome(s) match"
            + (f"; showing {len(items)}." if len(items) != total else ".")
        )
    ]
    lines.append(
        _table(
            ("id", "statement", "importance", "satisfaction", "opportunity"),
            [
                (
                    str(item.get("id", "")),
                    _truncate(str(item.get("statement", ""))),
                    _num(item.get("importance", "")),
                    _num(item.get("satisfaction", "")),
                    _num(item.get("opportunity_score", "")),
                )
                for item in items
            ],
            empty="",
        )
    )
    facets = result.get("facets", {})
    for dimension, label, names in (
        ("stage", "stage", {}),
        ("theme", "theme", theme_names),
        ("confidence", "confidence", {}),
    ):
        counts = facets.get(dimension, {})
        shown = [f"{names.get(key, key)}={value}" for key, value in counts.items() if value]
        if shown:
            lines.append(f"{label}: " + "  ".join(shown))
    return "\n".join(line for line in lines if line)


def _line_span(lines: Any) -> str:
    """The file lines a theme note covers: ``line 8`` or ``lines 8, 10, 11``."""
    if not isinstance(lines, list):
        return str(lines)
    named = ", ".join(str(line) for line in lines)
    return f"lines {named}" if len(lines) > 1 else f"line {named}"


def render_import_report(report: Any, *, as_json: bool) -> str:
    """Render an import: what it wrote, what it refused, and what it could not decide."""
    data = report.as_dict() if hasattr(report, "as_dict") else report
    if as_json:
        return _json(data)
    if not isinstance(data, dict):
        return str(data)
    created = data.get("created", [])
    refused = data.get("refused", [])
    dry_run = bool(data.get("dry_run"))
    verb = "Would create" if dry_run else "Created"
    headline = f"{verb} {len(created)} outcome(s)"
    lines = [f"{headline}; {len(refused)} refused." if refused else f"{headline}."]
    lines.append(
        _table(
            ("line", "statement", "reason"),
            [
                (
                    str(row.get("line", "")),
                    _truncate(str(row.get("statement", ""))),
                    # The ODI-format verdict can run to a paragraph, which would stretch every
                    # row of the table to its length; ``--json`` carries it whole.
                    _truncate(str(row.get("reason", "")), _REASON_WIDTH),
                )
                for row in refused
            ],
            empty="Every row wrote.",
        )
    )
    for entry in data.get("unmatched_themes", []):
        lines.append(
            f'theme "{entry.get("name", "")}" matches no theme on this job, so those rows '
            f"were created unfiled ({_line_span(entry.get('lines', []))})"
        )
    for entry in data.get("ambiguous_themes", []):
        candidates = entry.get("candidate_ids", [])
        ids = ", ".join(str(candidate) for candidate in candidates)
        lines.append(
            f'theme "{entry.get("name", "")}" matches {len(candidates)} themes ({ids}), so '
            f"those rows were created unfiled ({_line_span(entry.get('lines', []))})"
        )
    for column, why in sorted(data.get("ignored_columns", {}).items()):
        lines.append(f'column "{column}" ignored: {why}')
    lines.extend(str(warning) for warning in data.get("warnings", []))
    aborted = data.get("aborted")
    if aborted:
        lines.append(f"stopped at line {aborted.get('line', '')}: {aborted.get('reason', '')}")
    if created and not dry_run:
        ids = " ".join(str(row.get("outcome_id", "")) for row in created)
        lines.append(
            "To take this back, delete each outcome created: agentic-odi desired-outcomes delete <id>"
        )
        lines.extend(textwrap.wrap(ids, width=80))
    return "\n".join(line for line in lines if line)


def render_evidence(item: Any, *, as_json: bool) -> str:
    """Render one evidence record as a labelled block or JSON."""
    if not isinstance(item, dict):
        return _json(item) if as_json else str(item)
    if as_json:
        return _json(item)
    return _block(
        [
            ("id", item.get("id", "")),
            ("source", item.get("source_name", "")),
            ("kind", item.get("source_kind", "")),
            ("item_type", item.get("item_type", "")),
            ("name", item.get("name", "")),
            ("url", item.get("url") or ""),
            ("job_id", item.get("job_id") or ""),
            ("step_id", item.get("step_id") or ""),
            ("outcome_id", item.get("outcome_id") or ""),
            ("content", item.get("content", "")),
        ]
    )


def render_evidence_list(items: Any, *, as_json: bool) -> str:
    """Render evidence records as an aligned table or JSON."""
    if not isinstance(items, list):
        return _json(items) if as_json else str(items)
    if as_json:
        return _json(items)
    return _table(
        ("id", "source", "item_type", "name", "url"),
        [
            (
                str(item.get("id", "")),
                _truncate(str(item.get("source_name", ""))),
                _truncate(str(item.get("item_type", ""))),
                _truncate(str(item.get("name", ""))),
                _truncate(str(item.get("url") or "")),
            )
            for item in items
        ],
        empty="No evidence found.",
    )


def render_signal_list(signals: Any, *, as_json: bool) -> str:
    """Render the signal inbox as an aligned table or JSON."""
    if not isinstance(signals, list):
        return _json(signals) if as_json else str(signals)
    if as_json:
        return _json(signals)
    return _table(
        ("id", "severity", "kind", "title"),
        [
            (
                str(item.get("id", "")),
                str(item.get("severity", "")),
                str(item.get("kind", "")),
                _truncate(str(item.get("title", ""))),
            )
            for item in signals
        ],
        empty="No signals yet — the inbox is only fed by real changes.",
    )


def render_alternative(item: Any, *, as_json: bool) -> str:
    """Render one alternative as a labelled block or JSON."""
    if not isinstance(item, dict):
        return _json(item) if as_json else str(item)
    if as_json:
        return _json(item)
    return _block(
        [
            ("id", item.get("id", "")),
            ("job_id", item.get("job_id", "")),
            ("name", item.get("name", "")),
            ("kind", item.get("kind", "")),
            ("source_kind", item.get("source_kind", "")),
            ("notes", _note_cell(item.get("notes"))),
        ]
    )


def render_alternative_list(
    items: Any, *, as_json: bool, empty: str = "No alternatives found."
) -> str:
    """Render alternatives as an aligned table or JSON.

    ``get_outcome_alternatives`` returns ``{alternative, link}`` pairs; a plain
    job-level list returns bare alternatives. Both render under the same table,
    so a caller never sees two shapes for the same noun.
    """
    if not isinstance(items, list):
        return _json(items) if as_json else str(items)
    if as_json:
        return _json(items)
    rows: list[tuple[str, ...]] = []
    for item in items:
        if isinstance(item, dict) and "alternative" in item:
            alternative = item.get("alternative") or {}
            link = item.get("link") or {}
        else:
            alternative = item
            link = {}
        rows.append(
            (
                str(alternative.get("id", "")),
                _truncate(str(alternative.get("name", ""))),
                _cell(alternative, "kind"),
                _num(link.get("adequacy", "")),
                str(link.get("usage_n", "") or ""),
            )
        )
    return _table(
        ("id", "name", "kind", "adequacy", "usage_n"),
        rows,
        empty=empty,
    )


def render_existing_solution(verdict: Any, *, as_json: bool) -> str:
    """Render the three-state existing-solution result.

    ``yes`` means a solution is recorded; ``no_linked_nothing`` means we asked
    and the customer uses nothing today; ``no_link_at_all`` means we have not
    asked. Only ``yes`` means a solution exists. The wording comes from the one
    core map so the CLI, the Studio and the brief cannot disagree.
    """
    if as_json:
        return _json(verdict)
    from agentic_odi_core import solution_label

    state = verdict.get("existing_solution") if isinstance(verdict, dict) else verdict
    return solution_label(str(state))


def render_saved(verb: str, outcome: Any, *, as_json: bool, noun: str = "Customer outcome") -> str:
    """Confirm a create/update, showing the record by default."""
    if not isinstance(outcome, dict):
        return _json(outcome) if as_json else str(outcome)
    if as_json:
        return _json(outcome)
    return f"{noun} {verb}: {outcome.get('id', '')}"


def _with_disproof_lines(body: str, result: dict[str, Any]) -> str:
    """Append one line per committed disproof condition, if any are committed."""
    lines = result.get("disproof") or []
    if not lines:
        return body
    rendered = [
        (
            f"  #{line.get('index')} {line.get('verdict')}: "
            f"{line['condition'].get('metric')} {line['condition'].get('operator')} "
            f"{_num(line['condition'].get('threshold'))} → "
            f"{_num(line['observed']) if line.get('observed') is not None else 'not measured'}"
        )
        for line in lines
    ]
    return "\n".join([body, "Disproof conditions:", *rendered])


def render_measurement(result: Any, *, as_json: bool) -> str:
    """Render a bet's measurement, with one line per disproof condition."""
    if not isinstance(result, dict):
        return _json(result) if as_json else str(result)
    if as_json:
        return _json(result)
    outcome = str(result.get("result", ""))
    if outcome == "no_data":
        body = (
            f"No data yet: no score at or after {result.get('measure_by', '')} "
            f"(looked {result.get('looked_at', '')})."
        )
        return _with_disproof_lines(body, result)
    parts = [
        f"{outcome.upper()}: observed {_num(result.get('observed', ''))} "
        f"vs target {_num(result.get('target', ''))} "
        f"against baseline {_num(result.get('baseline', ''))}"
    ]
    if result.get("snapshot_at"):
        parts.append(f"snapshot {result['snapshot_at']}")
    return _with_disproof_lines("; ".join(parts), result)


def render_disproof_report(result: Any, *, as_json: bool) -> str:
    """Render per-condition disproof verdicts, keeping no_data distinct from holding."""
    if not isinstance(result, dict):
        return _json(result) if as_json else str(result)
    if as_json:
        return _json(result)
    lines = result.get("conditions") or []
    if not lines:
        return "No disproof conditions committed yet."
    rows: list[tuple[str, ...]] = []
    for line in lines:
        condition = line.get("condition", {})
        observed = line.get("observed")
        rows.append(
            (
                str(line.get("index", "")),
                str(line.get("verdict", "")),
                str(condition.get("metric", "")),
                str(condition.get("operator", "")),
                _num(condition.get("threshold", "")),
                _num(observed) if observed is not None else "not measured",
                str(condition.get("by_date", "")),
            )
        )
    table = _table(
        ("#", "verdict", "metric", "op", "threshold", "observed", "by"),
        rows,
        empty="No disproof conditions committed yet.",
    )
    summary = result.get("summary") or {}
    if summary:
        counts = ", ".join(f"{key} {value}" for key, value in summary.items())
        return f"{table}\n\n{counts}"
    return table


def render_deleted(outcome_id: str, *, as_json: bool, noun: str = "customer outcome") -> str:
    if as_json:
        return _json({"id": outcome_id, "deleted": True})
    return f"Deleted {noun}: {outcome_id}"


def render_score(importance: float, satisfaction: float, score: float, *, as_json: bool) -> str:
    if as_json:
        return _json(
            {"importance": importance, "satisfaction": satisfaction, "opportunity_score": score}
        )
    return f"Opportunity score: {score:.2f}"


def _cell(item: Any, key: str) -> str:
    """A table cell, unwrapping enums so it reads `oneshot`, not `Trigger.ONESHOT`."""
    value = item.get(key, "")
    return str(getattr(value, "value", value))


def render_scheduled_work_list(items: Any, *, as_json: bool) -> str:
    if not isinstance(items, list):
        return _json(items) if as_json else str(items)
    if as_json:
        return _json(items)
    return _table(
        ("id", "name", "agent_id", "trigger_type", "expression", "status"),
        [
            (
                _cell(item, "id"),
                _truncate(_cell(item, "name")),
                _cell(item, "agent_id"),
                _cell(item, "trigger_type"),
                _cell(item, "schedule_expression"),
                _cell(item, "status"),
            )
            for item in items
        ],
        empty="No scheduled work found.",
    )


def render_score_history(snapshots: Any, *, as_json: bool) -> str:
    """Render an outcome's accepted score snapshots, oldest first.

    Each row carries the score *and* its sample/method companions, because a
    history of bare numbers cannot say whether the evidence changed or the
    estimate did. Deltas are not computed here: the baseline/sign policy is a
    pending decision, so this shows the recorded states only.
    """
    if not isinstance(snapshots, list):
        return _json(snapshots) if as_json else str(snapshots)
    if as_json:
        return _json(snapshots)
    return _table(
        headers=("at", "importance", "satisfaction", "opportunity", "sample", "note"),
        rows=[
            (
                str(snapshot.get("at", "")),
                _num(snapshot.get("importance", "")),
                _num(snapshot.get("satisfaction", "")),
                _num(snapshot.get("opportunity_score", "")),
                _sample_label(snapshot),
                _note_cell(snapshot.get("note")),
            )
            for snapshot in snapshots
        ],
        empty="No score history recorded yet.",
    )


def render_outcome_delta(delta: Any, *, as_json: bool = False) -> str:
    """Render the signed change across an outcome's snapshots (B6.1).

    The sign is the product's direction rule, so it is rendered from the delta
    the service computed, never recomputed here.
    """
    if not isinstance(delta, dict):
        return _json(delta) if as_json else str(delta)
    if as_json:
        return _json(delta)
    direction = str(delta.get("direction", "flat"))
    arrow = {"up": "^", "down": "v", "flat": "="}.get(direction, "?")
    return (
        f"Change: importance {_signed(delta.get('importance'))}, "
        f"satisfaction {_signed(delta.get('satisfaction'))}, "
        f"opportunity {_signed(delta.get('opportunity'))} ({arrow} {direction})"
    )


def _signed(value: Any) -> str:
    if value is None:
        return "unknown"
    return f"{float(value):+g}"


def _verdict(segment: dict[str, Any]) -> str:
    """A verdict never appears without its confidence, and never when unscored."""
    verdict = _cell(segment, "verdict")
    if not verdict or verdict == "None":
        return f"not classifiable (confidence {_num(segment.get('confidence', ''))})"
    return f"{verdict} (confidence {_num(segment.get('confidence', ''))})"


def _freshness(artifact: dict[str, Any]) -> str:
    """Whether the store has moved on since this was derived.

    ``stale`` is computed when the record is read, so it is absent from a record
    an older backend returned. That absence reads as "unknown", never "current".
    """
    stale = artifact.get("stale")
    if stale is True:
        return "stale — re-run"
    if stale is False:
        return "current"
    return "unknown"


def render_segment_list(segments: Any, *, as_json: bool) -> str:
    """Render segments as a table where every verdict carries its confidence."""
    if not isinstance(segments, list):
        return _json(segments) if as_json else str(segments)
    if as_json:
        return _json(segments)
    return _table(
        ("id", "people", "job_id", "outcomes", "verdict", "basis", "freshness"),
        [
            (
                _cell(item, "id"),
                _truncate(_cell(item, "people")),
                _cell(item, "job_id"),
                str(len(item.get("outcome_ids") or [])),
                _verdict(item),
                _cell(item, "basis") or "—",
                _freshness(item),
            )
            for item in segments
        ],
        empty="No segments yet — run `odi segments run` on a scored job.",
    )


def render_segment(segment: Any, *, as_json: bool) -> str:
    """Render one segment, including the outcomes it rests on."""
    if not isinstance(segment, dict):
        return _json(segment) if as_json else str(segment)
    if as_json:
        return _json(segment)
    outcome_ids = segment.get("outcome_ids") or []
    return "\n".join(
        [
            _block(
                [
                    ("id", _cell(segment, "id")),
                    ("name", _cell(segment, "name")),
                    ("people", _cell(segment, "people")),
                    ("inferred", _cell(segment, "people_inferred")),
                    ("job", _cell(segment, "job_statement")),
                    ("verdict", _verdict(segment)),
                    ("basis", _cell(segment, "basis") or "—"),
                    ("freshness", _freshness(segment)),
                    ("evidence", f"{len(outcome_ids)} outcomes"),
                ]
            ),
            "",
            str(segment.get("rationale", "")),
        ]
    )


def render_study_list(studies: Any, *, as_json: bool) -> str:
    """Render studies as a table: a wave is meaningless without its status."""
    if not isinstance(studies, list):
        return _json(studies) if as_json else str(studies)
    if as_json:
        return _json(studies)
    return _table(
        ("id", "name", "wave", "status", "job_id"),
        [
            (
                _cell(item, "id"),
                _truncate(_cell(item, "name")),
                _cell(item, "wave"),
                _cell(item, "status"),
                _cell(item, "job_id"),
            )
            for item in studies
        ],
        empty="No studies yet — run `odi studies open` on a job.",
    )


def render_study(study: Any, *, as_json: bool) -> str:
    """Render one study: the pass it names and where it stands."""
    if not isinstance(study, dict):
        return _json(study) if as_json else str(study)
    if as_json:
        return _json(study)
    return _block(
        [
            ("id", _cell(study, "id")),
            ("name", _cell(study, "name")),
            ("wave", _cell(study, "wave")),
            ("status", _cell(study, "status")),
            ("job", _cell(study, "job_id")),
            ("opened", _cell(study, "opened_at")),
            ("closed", _cell(study, "closed_at") or "—"),
            ("method notes", _cell(study, "method_notes") or "—"),
        ]
    )


def render_theme_list(themes: Any, *, as_json: bool) -> str:
    """Render themes as a table: name, parent, and the job they organize."""
    if not isinstance(themes, list):
        return _json(themes) if as_json else str(themes)
    if as_json:
        return _json(themes)
    return _table(
        ("id", "name", "parent", "job_id", "ordinal"),
        [
            (
                _cell(item, "id"),
                _truncate(_cell(item, "name")),
                _cell(item, "parent_id"),
                _cell(item, "job_id"),
                _cell(item, "ordinal"),
            )
            for item in themes
        ],
        empty="No themes yet — `odi themes add --name <name>` names your first group.",
    )


def render_theme(theme: Any, *, as_json: bool) -> str:
    """Render one theme: its name and its place in the tree."""
    if not isinstance(theme, dict):
        return _json(theme) if as_json else str(theme)
    if as_json:
        return _json(theme)
    return _block(
        [
            ("id", _cell(theme, "id")),
            ("name", _cell(theme, "name")),
            ("parent", _cell(theme, "parent_id")),
            ("job", _cell(theme, "job_id")),
            ("ordinal", _cell(theme, "ordinal")),
            ("description", _cell(theme, "description")),
        ]
    )


def render_theme_deleted(result: dict[str, Any], *, as_json: bool) -> str:
    """Report a deletion and the children that moved up."""
    if as_json:
        return _json(result)
    reparented = result.get("reparented") or []
    return f"Deleted theme {result.get('name')!r}; moved {len(reparented)} child theme(s) up."


def _rollup_top(rollup: dict[str, Any]) -> str:
    """The branch's top opportunity, or the reason there isn't one.

    A theme nobody has scored has no opportunity to name, and printing ``0.00`` for it would
    read as a measured low rather than a missing measurement.
    """
    top = rollup.get("top_opportunity")
    if top is None:
        return "no outcomes yet" if not rollup.get("outcomes") else "nothing measured yet"
    statement = str(rollup.get("top_statement") or "")
    return f"{_num(top)} — {_truncate(statement)}" if statement else _num(top)


def render_theme_rollup(rollup: Any, *, as_json: bool) -> str:
    """Render one theme's rollup: what its branch holds and the top of it."""
    if not isinstance(rollup, dict):
        return _json(rollup) if as_json else str(rollup)
    if as_json:
        return _json(rollup)
    rows = [("theme", _cell(rollup, "name"))]
    outcomes = rollup.get("outcomes") or 0
    if not outcomes:
        rows.append(("holds", "no outcomes yet"))
        return _block(rows)
    rows.append(("holds", f"{outcomes} outcome(s), {rollup.get('measured') or 0} measured"))
    rows.append(("top", _rollup_top(rollup)))
    return _block(rows)


def render_theme_rollup_list(rollups: Any, *, as_json: bool) -> str:
    """Render every rollup in scope, in the order a tree is drawn."""
    if not isinstance(rollups, list):
        return _json(rollups) if as_json else str(rollups)
    if as_json:
        return _json(rollups)
    return _table(
        ("theme", "outcomes", "measured", "top"),
        [
            (
                _truncate(_cell(item, "name")),
                _cell(item, "outcomes"),
                _cell(item, "measured"),
                _rollup_top(item),
            )
            for item in rollups
        ],
        empty="No themes yet — `odi themes add --name <name>` names your first group.",
    )


def render_strategy(strategy: Any, *, as_json: bool) -> str:
    """Render the chosen path with every path it beat.

    A strategy whose rejections are missing is rendered as the incomplete record
    it is rather than being shown as a recommendation.
    """
    if strategy is None:
        return "null" if as_json else "No strategy recorded — run `odi strategy propose`."
    if not isinstance(strategy, dict):
        return _json(strategy) if as_json else str(strategy)
    if as_json:
        return _json(strategy)
    lines = [
        _block(
            [
                ("id", _cell(strategy, "id")),
                ("path", _cell(strategy, "kind")),
                ("segment", _cell(strategy, "segment_id") or "—"),
                ("basis", _cell(strategy, "basis") or "—"),
                ("bets", str(len(strategy.get("bets") or []))),
                ("freshness", _freshness(strategy)),
            ]
        ),
        "",
        str(strategy.get("thesis", "")),
    ]
    bets = strategy.get("bets") or []
    if bets:
        lines.append("")
        lines.extend(f"- {bet}" for bet in bets)
    rejected = strategy.get("rejected") or []
    if rejected:
        lines.append("")
        lines.append("Paths this one beat:")
        lines.extend(f"- {_cell(item, 'kind')}: {item.get('why', '')}" for item in rejected)
    else:
        lines.append("")
        lines.append("No rejected paths recorded — this is a conclusion, not a recommendation.")
    return "\n".join(lines)


def render_interview(item: Any, *, as_json: bool) -> str:
    """Render one interview as a labelled block or JSON."""
    if not isinstance(item, dict):
        return _json(item) if as_json else str(item)
    if as_json:
        return _json(item)
    return _block(
        [
            ("id", item.get("id", "")),
            ("title", item.get("title", "")),
            ("participant", item.get("participant_label", "")),
            ("role", item.get("participant_role") or ""),
            ("job_id", item.get("job_id") or ""),
            ("conducted_at", item.get("conducted_at") or ""),
            ("source_kind", item.get("source_kind", "")),
        ]
    )


def render_interview_list(items: Any, *, as_json: bool) -> str:
    """Render interviews as an aligned table or JSON."""
    if not isinstance(items, list):
        return _json(items) if as_json else str(items)
    if as_json:
        return _json(items)
    return _table(
        ("id", "title", "participant", "role"),
        [
            (
                str(item.get("id", "")),
                _truncate(str(item.get("title", ""))),
                _truncate(str(item.get("participant_label", ""))),
                _truncate(str(item.get("participant_role") or "")),
            )
            for item in items
        ],
        empty="No interviews found.",
    )


def render_quote_list(items: Any, *, as_json: bool) -> str:
    """Render quotes as an aligned table or JSON, with ordinal and speaker."""
    if not isinstance(items, list):
        return _json(items) if as_json else str(items)
    if as_json:
        return _json(items)
    return _table(
        ("#", "speaker", "text"),
        [
            (
                str(item.get("ordinal", "")),
                _truncate(str(item.get("speaker") or "—"), 18),
                _truncate(str(item.get("text", ""))),
            )
            for item in items
        ],
        empty="No quotes found.",
    )


def _when(value: Any) -> str:
    """One funnel timestamp, or the blank that says it has not happened."""
    if not value:
        return "—"
    text = str(value)
    try:
        parsed = datetime.fromisoformat(text)
    except ValueError:
        return text
    return parsed.astimezone(timezone.utc).strftime("%Y-%m-%d %H:%M")


def _share(value: Any) -> str:
    """A conversion that cannot be measured is blank, not zero.

    "Nobody has got this far" and "there is nothing to compare against yet" are
    different facts; printing 0% for the second one would be a lie about people.
    """
    if value is None:
        return "—"
    return f"{float(value) * 100:.0f}%"


def render_funnel_summary(counts: Any, conversions: Any, *, as_json: bool) -> str:
    """Render the onboarding funnel: five counters, their window, and the step between them."""
    if as_json:
        return _json({"events": counts, "conversions": conversions})
    if not any(int(view["counts"]) for view in counts.values()):
        return (
            "Nothing counted yet — no launch, message, outcome, score or return "
            "in this store's event log."
        )
    reached = {row["to"]: row["conversion"] for row in conversions}
    return _table(
        ("counter", "count", "first seen", "last seen", "from previous"),
        [
            (
                name,
                str(view["counts"]),
                _when(view["first_seen"]),
                _when(view["last_seen"]),
                _share(reached.get(name)),
            )
            for name, view in counts.items()
        ],
        empty="Nothing counted yet — this store has no funnel events.",
    )


def render_candidate(item: Any, *, as_json: bool) -> str:
    """Render one outcome candidate as a labelled block or JSON."""
    if not isinstance(item, dict):
        return _json(item) if as_json else str(item)
    if as_json:
        return _json(item)
    return _block(
        [
            ("id", item.get("id", "")),
            ("status", item.get("status", "")),
            ("statement", item.get("statement", "")),
            ("confidence", item.get("confidence", "")),
            ("quote_id", item.get("quote_id") or ""),
            ("rationale", item.get("rationale") or ""),
            ("outcome_id", item.get("outcome_id") or ""),
        ]
    )


def render_candidate_list(items: Any, *, as_json: bool) -> str:
    """Render outcome candidates as an aligned table or JSON."""
    if not isinstance(items, list):
        return _json(items) if as_json else str(items)
    if as_json:
        return _json(items)
    return _table(
        ("id", "status", "statement"),
        [
            (
                str(item.get("id", "")),
                str(item.get("status", "")),
                _truncate(str(item.get("statement", ""))),
            )
            for item in items
        ],
        empty="No outcome candidates found.",
    )


def render_duplicate_groups(payload: Any, *, as_json: bool) -> str:
    """Render suggested duplicate candidate groups as a table or JSON."""
    if as_json:
        return _json(payload)
    groups = payload.get("groups", []) if isinstance(payload, dict) else payload
    if not isinstance(groups, list):
        return str(payload)
    return _table(
        ("group", "candidate_ids"),
        [
            (str(index), ", ".join(str(candidate_id) for candidate_id in group))
            for index, group in enumerate(groups, start=1)
        ],
        empty="No duplicate candidates suggested.",
    )


def render_candidate_merge(payload: Any, *, as_json: bool) -> str:
    """Render a group merge: the target outcome, new evidence, merged candidates."""
    if not isinstance(payload, dict):
        return _json(payload) if as_json else str(payload)
    if as_json:
        return _json(payload)
    outcome = payload.get("outcome") or {}
    evidence = payload.get("evidence") or []
    merged = payload.get("merged") or []
    return _block(
        [
            ("outcome_id", outcome.get("id", "")),
            ("statement", outcome.get("statement", "")),
            ("evidence_added", len(evidence)),
            (
                "candidates_merged",
                ", ".join(str(item.get("id", "")) for item in merged) or "none",
            ),
        ]
    )


def render_link_list(items: Any, *, as_json: bool) -> str:
    """Render links as an aligned table or JSON."""
    if not isinstance(items, list):
        return _json(items) if as_json else str(items)
    if as_json:
        return _json(items)
    return _table(
        ("id", "source", "target", "relationship"),
        [
            (
                str(item.get("id", "")),
                f"{item.get('source_type', '')}:{item.get('source_id', '')}",
                f"{item.get('target_type', '')}:{item.get('target_id', '')}",
                str(item.get("relationship_type", "")),
            )
            for item in items
        ],
        empty="No links found.",
    )


def render_solution(item: Any, *, as_json: bool) -> str:
    """Render one proposed solution as a labelled block or JSON."""
    if not isinstance(item, dict):
        return _json(item) if as_json else str(item)
    if as_json:
        return _json(item)
    return _block(
        [
            ("id", item.get("id", "")),
            ("title", item.get("title", "")),
            ("hypothesis", item.get("hypothesis", "")),
            ("status", item.get("status", "")),
            ("strategy_path", item.get("strategy_path") or ""),
            ("outcome_ids", ", ".join(item.get("outcome_ids", [])) or ""),
            ("evidence_ids", ", ".join(item.get("evidence_ids", [])) or ""),
            ("created_at", item.get("created_at", "")),
        ]
    )


def render_solution_list(items: Any, *, as_json: bool) -> str:
    """Render proposed solutions as an aligned table or JSON."""
    if not isinstance(items, list):
        return _json(items) if as_json else str(items)
    if as_json:
        return _json(items)
    return _table(
        ("id", "title", "status", "strategy_path", "outcomes"),
        [
            (
                str(item.get("id", "")),
                _truncate(str(item.get("title", ""))),
                str(item.get("status", "")),
                str(item.get("strategy_path") or ""),
                str(len(item.get("outcome_ids", []))),
            )
            for item in items
        ],
        empty="No solutions found.",
    )


def render_candidate_acceptance(result: Any, *, as_json: bool) -> str:
    """Render an acceptance: the new outcome, its score, and the evidence quote."""
    if not isinstance(result, dict):
        return _json(result) if as_json else str(result)
    if as_json:
        return _json(result)
    outcome = result.get("outcome", {})
    return f"Outcome created: {outcome.get('id', '')}"


def render_review_prompt(
    position: int,
    total: int,
    candidate: dict[str, Any],
    quote: dict[str, Any] | None,
) -> str:
    """One review step: the progress line, the statement, and its source quote.

    The candidate statement and the verbatim quote stay paired so a person
    decides with the evidence in view.
    """
    lines = [f"[{position}/{total}] {candidate.get('id', '')}"]
    statement = str(candidate.get("statement", "")).strip()
    lines.append(f"  statement  {statement}")
    if quote is not None:
        speaker = quote.get("speaker")
        prefix = f"{speaker}: " if speaker else ""
        lines.append(f"  quote      {prefix}{quote.get('text', '')}")
    else:
        lines.append("  quote      (the source quote is missing)")
    if candidate.get("confidence") is not None:
        lines.append(f"  confidence {_num(candidate.get('confidence'))}")
    return "\n".join(lines)


def render_review_summary(result: dict[str, Any]) -> str:
    """The end-of-pass tally: what was accepted, merged, rejected, or skipped."""
    parts = [
        f"accepted {result.get('accepted', 0)}",
        f"merged {result.get('merged', 0)}",
        f"rejected {result.get('rejected', 0)}",
        f"skipped {result.get('skipped', 0)}",
    ]
    failed = result.get("failed", 0)
    if failed:
        parts.append(f"failed {failed}")
    return "Review complete: " + ", ".join(parts) + "."


def render_score_prompt(
    position: int,
    total: int,
    outcome: dict[str, Any],
    sentence: str | None,
) -> str:
    """One scoring step: the progress line, the current score, and the sentence.

    The customer's sentence stays beside the number so a person scores with the
    evidence in view. When no sentence was captured the prompt says so rather
    than inventing one.
    """
    lines = [f"[{position}/{total}] {outcome.get('id', '')}"]
    statement = str(outcome.get("statement", "")).strip()
    lines.append(f"  statement    {statement}")
    importance = outcome.get("importance")
    satisfaction = outcome.get("satisfaction")
    if importance is None or satisfaction is None:
        lines.append("  current      unscored")
    else:
        lines.append(
            f"  current      importance {_num(importance)}  satisfaction {_num(satisfaction)}"
        )
    lines.append(
        f"  customer     {sentence}"
        if sentence
        else "  customer     (no customer sentence captured)"
    )
    return "\n".join(lines)


def render_score_summary(result: dict[str, Any]) -> str:
    """The end-of-pass tally: what was scored, skipped, failed, or undone."""
    parts = [
        f"scored {result.get('scored', 0)}",
        f"skipped {result.get('skipped', 0)}",
    ]
    undone = result.get("undone", 0)
    if undone:
        parts.append(f"undone {undone}")
    failed = result.get("failed", 0)
    if failed:
        parts.append(f"failed {failed}")
    return "Scoring complete: " + ", ".join(parts) + "."
