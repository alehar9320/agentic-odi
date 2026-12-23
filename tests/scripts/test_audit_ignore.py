"""The accepted-advisory ledger is the gate's memory (#1090).

`security/audit-ignore.toml` records the advisories the repository accepts rather
than fixes, and `scripts/audit_ignore.py` reads it three ways: to validate the
ledger, to build the audit tools' ignore arguments, and to filter `npm audit`,
which has no ignore flag. Each way can fail silently — an expired entry that is
never checked, an id that does not reach the tool, an npm advisory that is high
but not in the ledger — so each is locked here.
"""

from __future__ import annotations

import json
from datetime import date, timedelta
from pathlib import Path

import pytest
import yaml

from scripts.audit_ignore import (
    EXPIRY_WARNING_DAYS,
    MAX_DAYS,
    Entry,
    expiring_soon,
    load,
    main,
    parse_ledger,
    unignored_npm_advisories,
    validate,
)

TODAY = date(2026, 11, 16)
ROOT = Path(__file__).resolve().parents[2]
CI = ROOT / ".github" / "workflows" / "ci.yml"
SNAPSHOT_STEP = "Check out the RustSec advisory database at a per-day snapshot"
AUDIT_STEP = "Audit the Tauri Cargo dependencies"
SNAPSHOT_DIR = "$RUNNER_TEMP/rustsec-advisory-db"


def _dependencies_step(name: str) -> str:
    workflow = yaml.safe_load(CI.read_text(encoding="utf-8"))
    for step in workflow["jobs"]["dependencies"]["steps"]:
        if step.get("name") == name:
            return str(step["run"])
    raise AssertionError(f"the dependencies job has no `{name}` step")


def test_the_cargo_audit_does_not_fetch_the_live_advisory_database() -> None:
    """The gate audits a pinned snapshot; a live clone makes it non-reproducible (#1325)."""
    run = _dependencies_step(AUDIT_STEP)

    assert "--db" in run, "cargo audit must read the pinned database, not its own clone"
    assert "--no-fetch" in run, "cargo audit would refresh the pinned database before auditing"
    assert SNAPSHOT_DIR in run, "the audit must read the database the snapshot step wrote"


def test_the_snapshot_step_pins_the_advisory_database_to_a_day() -> None:
    """Same day, same data: the ref is the last commit before UTC midnight."""
    run = _dependencies_step(SNAPSHOT_STEP)

    assert "RustSec/advisory-db" in run
    assert "rev-list" in run and "--before" in run
    assert "checkout" in run
    assert SNAPSHOT_DIR in run, "the snapshot must be written where the audit reads it"
    assert "::error::" in run, "an empty snapshot must fail loudly, not audit an empty database"


def _entry(**overrides: object) -> Entry:
    fields = {
        "id": "GHSA-aaaa-bbbb-cccc",
        "package": "example",
        "reason": "accepted for the test",
        "expires": TODAY,
    }
    fields.update(overrides)
    return Entry(**fields)  # type: ignore[arg-type]


def test_the_committed_ledger_parses_and_validates() -> None:
    entries = load()

    assert entries, "the committed ledger is empty; the gate would accept anything"
    assert validate(entries, TODAY) == []


def test_parse_reads_every_ignore_table() -> None:
    text = """
    # a comment
    [[ignore]]
    id = "GHSA-1"   # trailing comment
    package = "one"
    reason = "why"
    expires = "2026-12-01"

    [[ignore]]
    id = "GHSA-2"
    package = "two"
    reason = "why not"
    expires = "2026-12-02"
    """

    entries = parse_ledger(text)

    assert [entry.id for entry in entries] == ["GHSA-1", "GHSA-2"]
    assert entries[0].expires == date(2026, 12, 1)


def test_parse_rejects_a_missing_key() -> None:
    with pytest.raises(ValueError, match="missing"):
        parse_ledger('[[ignore]]\nid = "GHSA-1"\npackage = "one"\nreason = "why"\n')


def test_parse_rejects_a_key_outside_a_table() -> None:
    with pytest.raises(ValueError, match="outside"):
        parse_ledger('id = "GHSA-1"\n')


def test_parse_rejects_an_unparseable_date() -> None:
    with pytest.raises(ValueError, match="expires"):
        parse_ledger('[[ignore]]\nid = "x"\npackage = "p"\nreason = "r"\nexpires = "soon"\n')


def test_an_expired_entry_fails() -> None:
    issues = validate([_entry(expires=date(2026, 11, 15))], TODAY)

    assert issues and "expired" in issues[0]


def test_an_entry_too_far_out_fails() -> None:
    far = TODAY + timedelta(days=MAX_DAYS + 1)

    issues = validate([_entry(expires=far)], TODAY)

    assert issues and "more than" in issues[0]


def test_an_entry_exactly_at_the_horizon_is_allowed() -> None:
    horizon = TODAY + timedelta(days=MAX_DAYS)

    assert validate([_entry(expires=horizon)], TODAY) == []


def test_a_duplicate_id_fails() -> None:
    issues = validate([_entry(), _entry()], TODAY)

    assert issues and "more than once" in issues[0]


def test_an_expiring_entry_is_warned_before_it_blocks_the_build() -> None:
    soon = _entry(id="GHSA-soon", expires=TODAY + timedelta(days=EXPIRY_WARNING_DAYS))
    later = _entry(id="GHSA-later", expires=TODAY + timedelta(days=EXPIRY_WARNING_DAYS + 1))

    warnings = expiring_soon([soon, later], TODAY)

    assert warnings == [
        f"GHSA-soon: expires {soon.expires.isoformat()} (within {EXPIRY_WARNING_DAYS} days)"
    ]


def test_an_already_expired_entry_is_an_error_not_only_a_warning() -> None:
    expired = _entry(id="GHSA-old", expires=TODAY - timedelta(days=1))

    assert expiring_soon([expired], TODAY) == []
    assert validate([expired], TODAY)


def test_check_prints_a_warning_but_still_passes_inside_the_window(tmp_path: Path, capsys) -> None:
    ledger = tmp_path / "audit-ignore.toml"
    expires = TODAY + timedelta(days=3)
    ledger.write_text(
        '[[ignore]]\nid = "GHSA-soon"\npackage = "example"\nreason = "why"\n'
        f'expires = "{expires.isoformat()}"\n',
        encoding="utf-8",
    )

    assert main(["--ledger", str(ledger), "--check", "--today", TODAY.isoformat()]) == 0

    captured = capsys.readouterr()
    assert "GHSA-soon" in captured.err
    assert "within" in captured.err
    assert "OK: 1 accepted advisories" in captured.out


def _npm_report(name: str, severity: str, advisory: str) -> str:
    return json.dumps(
        {
            "vulnerabilities": {
                name: {
                    "severity": severity,
                    "via": [{"url": f"https://github.com/advisories/{advisory}"}],
                }
            }
        }
    )


def test_a_high_advisory_not_in_the_ledger_fails() -> None:
    report = _npm_report("pdfjs-dist", "high", "GHSA-hq66-cqwq-w95j")

    remaining = unignored_npm_advisories(report, [])

    assert remaining == ["pdfjs-dist: GHSA-hq66-cqwq-w95j"]


def test_a_high_advisory_in_the_ledger_passes() -> None:
    report = _npm_report("pdfjs-dist", "high", "GHSA-hq66-cqwq-w95j")

    remaining = unignored_npm_advisories(report, [_entry(id="GHSA-hq66-cqwq-w95j")])

    assert remaining == []


def test_a_low_advisory_is_not_blocking() -> None:
    report = _npm_report("left-pad", "moderate", "GHSA-low0-low0-low0")

    assert unignored_npm_advisories(report, []) == []


def test_a_critical_advisory_is_blocking() -> None:
    report = _npm_report("bad", "critical", "GHSA-crit-ical-0001")

    assert unignored_npm_advisories(report, []) == ["bad: GHSA-crit-ical-0001"]


@pytest.mark.parametrize(
    "report",
    [
        '{"error": {"code": "EAI", "summary": "npm failed"}}',
        "{}",
        '{"advisories": {}}',
        "[]",
        '"text"',
    ],
    ids=[
        "error-payload",
        "empty-object",
        "old-advisories-format",
        "top-level-list",
        "top-level-string",
    ],
)
def test_an_unusable_npm_report_fails_closed(report: str) -> None:
    with pytest.raises(ValueError, match="vulnerabilities"):
        unignored_npm_advisories(report, [])


def test_an_empty_vulnerabilities_object_is_a_clean_report() -> None:
    assert unignored_npm_advisories('{"vulnerabilities": {}}', []) == []


def test_main_fails_closed_on_an_unusable_npm_report(tmp_path: Path, capsys) -> None:
    report = tmp_path / "npm.json"
    report.write_text('{"error": {"code": "EAI", "summary": "npm failed"}}', encoding="utf-8")

    assert main(["--npm-json", str(report)]) == 1

    captured = capsys.readouterr()
    assert "unusable npm audit report" in captured.err
    assert "OK:" not in captured.out


def test_main_passes_a_clean_npm_report(tmp_path: Path, capsys) -> None:
    report = tmp_path / "npm.json"
    report.write_text('{"vulnerabilities": {}}', encoding="utf-8")

    assert main(["--npm-json", str(report)]) == 0
    assert "OK:" in capsys.readouterr().out
