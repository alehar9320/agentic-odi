"""The job statement rule is one rule in two languages, not two rules.

`packages/core` stores the massaged Job-to-be-Done name and the Studio's browser
store massages it too. The two helpers read one shared fixture
(`packages/core/tests/fixtures/job-statements.json`) for behaviour, and this
test pins the constants they both derive from so neither can drift silently.
"""

from __future__ import annotations

import re
from pathlib import Path

from agentic_odi_core.job_statements import JOB_STATEMENT_EXAMPLE, JOB_STATEMENT_FORMAT
from agentic_odi_core.models import JOB_NAME_MAX_LENGTH, JOB_NAME_MIN_LENGTH

JOB_STATEMENT_TS = Path(__file__).resolve().parents[1] / "apps/studio/src/lib/jobStatement.ts"


def _ts_source() -> str:
    return JOB_STATEMENT_TS.read_text(encoding="utf-8")


def test_both_languages_share_the_stored_job_name_bound() -> None:
    min_match = re.search(r"^export const JOB_NAME_MIN_LENGTH = (\d+);", _ts_source(), re.MULTILINE)
    assert min_match is not None, f"{JOB_STATEMENT_TS} does not export JOB_NAME_MIN_LENGTH"
    assert int(min_match.group(1)) == JOB_NAME_MIN_LENGTH

    max_match = re.search(r"^export const JOB_NAME_MAX_LENGTH = (\d+);", _ts_source(), re.MULTILINE)
    assert max_match is not None, f"{JOB_STATEMENT_TS} does not export JOB_NAME_MAX_LENGTH"
    assert int(max_match.group(1)) == JOB_NAME_MAX_LENGTH


def test_both_languages_state_the_same_job_statement_format() -> None:
    source = _ts_source()
    assert f'export const JOB_STATEMENT_FORMAT = "{JOB_STATEMENT_FORMAT}";' in source
    assert f'export const JOB_STATEMENT_EXAMPLE = "{JOB_STATEMENT_EXAMPLE}";' in source
