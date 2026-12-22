"""Strict boolean settings, read in one place (issue #1084).

A consumer that read the raw string treated ``AGENTIC_ODI_DISABLE_SPA=0`` as
truthy, so the value that says "off" switched the feature off *and* a value
that says "on" did the same. These tests pin the accepted spellings and the
error a malformed one raises.
"""

from __future__ import annotations

import pytest
from agentic_odi_core import settings
from agentic_odi_core.errors import ConfigurationError

VARIABLE = "AGENTIC_ODI_TEST_FLAG"


@pytest.fixture(autouse=True)
def _clear_settings_env(monkeypatch: pytest.MonkeyPatch) -> None:
    for name in (VARIABLE, settings.NO_UPDATE_ENV, settings.DISABLE_SPA_ENV):
        monkeypatch.delenv(name, raising=False)


@pytest.mark.parametrize("spelling", ["1", "true", "TRUE", "yes", "on", " On "])
def test_true_spellings_are_true(monkeypatch: pytest.MonkeyPatch, spelling: str) -> None:
    monkeypatch.setenv(VARIABLE, spelling)

    assert settings.boolean(VARIABLE, False) is True


@pytest.mark.parametrize("spelling", ["0", "false", "FALSE", "no", "off", " off "])
def test_false_spellings_are_false(monkeypatch: pytest.MonkeyPatch, spelling: str) -> None:
    monkeypatch.setenv(VARIABLE, spelling)

    assert settings.boolean(VARIABLE, True) is False


def test_unset_and_empty_use_the_default(monkeypatch: pytest.MonkeyPatch) -> None:
    assert settings.boolean(VARIABLE, True) is True

    monkeypatch.setenv(VARIABLE, "   ")

    assert settings.boolean(VARIABLE, True) is True


def test_a_malformed_value_names_the_variable_and_the_accepted_form(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    monkeypatch.setenv(VARIABLE, "maybe")

    with pytest.raises(ConfigurationError) as exc_info:
        settings.boolean(VARIABLE, False)

    message = str(exc_info.value)
    assert VARIABLE in message
    assert "maybe" in message
    assert settings.BOOLEAN_FORM in message


def test_no_update_reads_its_own_variable(monkeypatch: pytest.MonkeyPatch) -> None:
    assert settings.no_update() is False

    monkeypatch.setenv(settings.NO_UPDATE_ENV, "0")
    assert settings.no_update() is False

    monkeypatch.setenv(settings.NO_UPDATE_ENV, "1")
    assert settings.no_update() is True


def test_disable_spa_reads_its_own_variable(monkeypatch: pytest.MonkeyPatch) -> None:
    assert settings.disable_spa() is False

    monkeypatch.setenv(settings.DISABLE_SPA_ENV, "0")
    assert settings.disable_spa() is False

    monkeypatch.setenv(settings.DISABLE_SPA_ENV, "yes")
    assert settings.disable_spa() is True
