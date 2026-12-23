"""Conversational job input is massaged into the Job-to-be-Done format."""

from __future__ import annotations

import json
import time
from pathlib import Path

import pytest
from agentic_odi_core import ODIService
from agentic_odi_core.job_statements import (
    JOB_STATEMENT_EXAMPLE,
    JOB_STATEMENT_FORMAT,
    massage_job_statement,
)
from agentic_odi_core.models import JOB_NAME_MAX_LENGTH, Job
from agentic_odi_core.repository import InMemoryRepository
from pydantic import ValidationError

FIXTURE = Path(__file__).resolve().parent / "fixtures" / "job-statements.json"


def _fixture() -> dict:
    return json.loads(FIXTURE.read_text(encoding="utf-8"))


_CASES = _fixture()["cases"]


def test_the_shared_fixture_states_the_job_statement_format() -> None:
    fixture = _fixture()

    assert fixture["format"] == JOB_STATEMENT_FORMAT
    assert fixture["example"] == JOB_STATEMENT_EXAMPLE


@pytest.mark.parametrize("case", _CASES, ids=lambda case: case["id"])
def test_conversational_input_is_massaged_into_the_job_format(case: dict) -> None:
    assert massage_job_statement(case["input"]) == case["expected"]


@pytest.mark.parametrize("case", _CASES, ids=lambda case: case["id"])
def test_massaging_twice_gives_the_same_job_statement(case: dict) -> None:
    assert massage_job_statement(case["expected"]) == case["expected"]


@pytest.mark.parametrize(
    "case",
    [case for case in _CASES if case["expected"]],
    ids=lambda case: case["id"],
)
def test_every_massaged_statement_is_a_legal_stored_job_name(case: dict) -> None:
    job = Job(name=case["expected"])

    assert job.name == case["expected"]
    assert len(job.name) <= JOB_NAME_MAX_LENGTH


@pytest.mark.parametrize(
    "name",
    [
        "Job",
        "Onboard",
        "Ship it",
        "Deploy a service",
        "Platform",
        "Music",
        "My real job",
        "Okay expenses before reimbursement",
        "I am responsible for supplier invoices",
    ],
)
def test_existing_clean_job_names_are_left_alone(name: str) -> None:
    assert massage_job_statement(name) == name


@pytest.mark.parametrize(
    "raw",
    [
        "Please, help me plan a trip",
        "'Help me' plan a trip",
        "(I'm trying to) plan a trip",
        "Okay, I need to reconcile invoices",
        "I'm trying to ...",
        "Please, help me!",
        "Help me to ...",
        "I want to go",
        "\ufeff'I'm trying to reconcile invoices'\ufeff",
    ],
)
def test_massage_is_idempotent_when_punctuation_exposes_framing(raw: str) -> None:
    once = massage_job_statement(raw)
    assert massage_job_statement(once) == once


def test_repeated_framing_prefixes_strip_in_linear_time() -> None:
    raw = ("I want to " * 2000) + "reconcile invoices"
    started = time.perf_counter()
    result = massage_job_statement(raw)
    elapsed = time.perf_counter() - started

    assert result == "Reconcile invoices"
    assert elapsed < 0.2


def test_add_job_stores_the_massaged_statement_not_the_sentence() -> None:
    service = ODIService(InMemoryRepository())

    job = service.add_job(
        "I need to reconcile supplier invoices before the close",
        description="The PM said it takes two days every month.",
    )

    assert job.name == "Reconcile supplier invoices before the close"
    assert job.description == "The PM said it takes two days every month."


def test_update_job_massages_a_conversational_rename() -> None:
    service = ODIService(InMemoryRepository())
    job = service.add_job("Onboard customers")

    updated = service.update_job(job.id, {"name": "We want to onboard a new supplier"})

    assert updated.name == "Onboard a new supplier"


def test_add_job_preserves_minimum_stored_length_for_short_tail() -> None:
    service = ODIService(InMemoryRepository())

    job = service.add_job("I want to go")

    assert job.name == "I want to go"


def test_a_blank_name_is_still_rejected() -> None:
    service = ODIService(InMemoryRepository())

    with pytest.raises(ValidationError):
        service.add_job("   ")
