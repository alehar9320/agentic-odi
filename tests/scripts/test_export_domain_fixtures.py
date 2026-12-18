"""The Studio's schedule port reads a fixture generated from core (issue #1296)."""

from __future__ import annotations

import json

import export_domain_fixtures


def test_committed_fixture_is_not_stale() -> None:
    assert export_domain_fixtures.main(["schedule", "--check"]) == 0


def test_every_case_names_its_due_items_and_next_runs() -> None:
    fixture = export_domain_fixtures.schedule_fixture()
    cases = fixture["cases"]
    assert [case["name"] for case in cases] == [
        "never run, not yet due",
        "never run, due",
        "ran once, due again",
        "missed several periods catches up once",
        "cancelled is never due",
        "completed one-shot has no next run",
        "mixed board selects only due items in input order",
        "no stamped next run falls back to the expression",
        "cron step fields stride from their start",
        "invalid ISO timestamps are refused",
        "past ISO one-shot is refused",
        "future ISO date-only is a one-shot",
        "relative overflow is refused and large valid delays compute",
    ]
    for case in cases:
        item_ids = [item["id"] for item in case["items"]]
        assert set(case["expected_next_run"]) == set(item_ids)
        assert set(case["expected_due_ids"]) <= set(item_ids)


def test_the_fixture_on_disk_is_the_one_core_renders() -> None:
    path = export_domain_fixtures.FIXTURES / "schedule.json"
    assert json.loads(path.read_text(encoding="utf-8")) == export_domain_fixtures.schedule_fixture()
