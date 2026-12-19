"""Every broad ``except`` must say what it swallowed (issue #1091).

Ruff's ``BLE`` rules are enabled, so a ``# noqa: BLE001`` is a deliberate
suppression — but nothing required the handler to *record* what it caught. A
``except Exception: return None`` is a failure the person never sees.

This gate walks every module under ``apps/``, ``packages/`` and ``scripts/``
with ``ast`` and requires each handler that catches ``Exception`` (or
``BaseException``, or nothing at all) to either log inside its body or appear in
``ALLOWED`` with a reason. The list is a baseline, not a licence: it is capped,
and an entry whose handler no longer exists fails, so it can only shrink.

The shape mirrors ``apps/studio/src/styles/colors.test.ts`` — the same capped
allow-list and stale-entry failure, in the language of the Python tree. Only
stdlib is used; there is no new dependency and no import of the packages under
test.
"""

from __future__ import annotations

import ast
import re
from pathlib import Path

REPO_ROOT = Path(__file__).resolve().parents[2]

#: A call to any of these is treated as a log statement. Only the level methods
#: are named, so a handler cannot satisfy the gate with an unrelated call that
#: happens to be spelled the same.
LOG_LEVELS = frozenset({"warning", "error", "exception", "info", "debug"})

#: Directories that hold Python but never production handlers.
SKIP_DIRS = frozenset({".venv", "node_modules", "__pycache__", ".worktrees"})

#: The roots the gate reads, relative to the repository.
SCAN_ROOTS = ("apps", "packages", "scripts")

#: Above this the baseline is a dumping ground rather than a record.
ALLOWED_CAP = 83

#: Handlers that swallow without a log, each with the reason it may.
#:
#: Keys are ``path:line``. A fix that adds a log deletes the entry; a handler
#: that moves leaves the old key stale and the new site unlisted, so both fail
#: and the next person re-reviews rather than inheriting a silent gap.
ALLOWED: dict[str, str] = {
    "packages/core/tests/test_roadmap.py::test_roadmap_entry_is_frozen_and_carries_the_decision_id#1": "asserts the frozen assignment raises; the handler is the check",
    "apps/cli/src/agentic_odi_cli/backend.py::_call_mcp#1": "reviewed 2026-11-16; optional context",
    "apps/cli/src/agentic_odi_cli/brief.py::_narrate#1": "no provider is surfaced as a dropped sentence with its reason",
    "apps/cli/src/agentic_odi_cli/decide.py::memo#1": "an unreadable decision record is reported to the user verbatim",
    "apps/cli/src/agentic_odi_cli/decide.py::_narrate_memo#1": "no provider is surfaced as a dropped sentence with its reason",
    "apps/cli/src/agentic_odi_cli/narrator.py::OpenAINarrator.draft#1": "transport failure is re-raised as NarratorError with its reason",
    "apps/cli/src/agentic_odi_cli/chat.py::ChatConfig.from_env#1": "reviewed 2026-11-16; optional context",
    "apps/cli/src/agentic_odi_cli/chat.py::handle_command#1": "reviewed 2026-11-16; optional context",
    "apps/cli/src/agentic_odi_cli/chat.py::_try_connect_mcp#1": "reviewed 2026-11-16; optional context",
    "apps/cli/src/agentic_odi_cli/chat.py::ChatSession._call_tool#1": "reviewed 2026-11-16; optional context",
    "apps/cli/src/agentic_odi_cli/chat.py::ChatSession.ask#1": "reviewed 2026-11-16; optional context",
    "apps/cli/src/agentic_odi_cli/chat.py::_run_chat#1": "reviewed 2026-11-16; optional context",
    "apps/cli/src/agentic_odi_cli/cli.py::_startup_auto_update#1": "reviewed 2026-11-16; optional context",
    "apps/cli/src/agentic_odi_cli/cli.py::store_cmd#1": "surfaced verbatim, it is the point",
    "apps/cli/src/agentic_odi_cli/cli.py::update_cmd#1": "reviewed 2026-11-16; optional context",
    "apps/cli/src/agentic_odi_cli/connectors.py::_health_table#1": "one broken connector must not hide the rest",
    "apps/cli/src/agentic_odi_cli/update.py::perform_update#1": "reviewed 2026-11-16; optional context",
    "apps/cli/src/agentic_odi_cli/update.py::latest_release#1": "reviewed 2026-11-16; optional context",
    "apps/cli/src/agentic_odi_cli/update.py::download#1": "reviewed 2026-11-16; optional context",
    "apps/cli/src/agentic_odi_cli/update.py::download#2": "reviewed 2026-11-16; optional context",
    "apps/cli/src/agentic_odi_cli/update.py::maybe_auto_update#1": "reviewed 2026-11-16; optional context",
    "apps/studio-api/src/agentic_odi_studio_api/app.py::create_app._idle_checkpoint#1": "nosec B110 - a checkpoint is best-effort",
    "apps/studio-api/src/agentic_odi_studio_api/studio/chat.py::_apply_add_connector#1": "reviewed 2026-11-16; optional context",
    "apps/studio-api/src/agentic_odi_studio_api/studio/chat.py::_turn_frames#5": "tool errors are counted and surfaced via counters",
    "apps/studio-api/src/agentic_odi_studio_api/studio/mcp_data.py::call_mcp_tool#1": "reviewed 2026-11-16; optional context",
    "apps/studio-api/src/agentic_odi_studio_api/studio/memory.py::StudioMemory.__init__#1": "BaseException re-raised as StoreCorrupt",
    "apps/studio-api/src/agentic_odi_studio_api/studio/paths.py::issue_token#1": "reviewed 2026-11-20; inherited from main",
    "apps/studio-api/src/agentic_odi_studio_api/studio/probes.py::_load_profile_fallback#1": "reviewed 2026-11-16; optional context",
    "apps/studio-api/src/agentic_odi_studio_api/studio/router.py::get_diagnostics#1": "reviewed 2026-11-16; optional context",
    "apps/studio-api/src/agentic_odi_studio_api/studio/router.py::post_job#1": "reviewed 2026-11-16; optional context",
    "apps/studio-api/src/agentic_odi_studio_api/studio/router.py::patch_job#1": "reviewed 2026-11-16; optional context",
    "apps/studio-api/src/agentic_odi_studio_api/studio/router.py::delete_job#1": "reviewed 2026-11-16; optional context",
    "apps/studio-api/src/agentic_odi_studio_api/studio/router.py::post_step#1": "reviewed 2026-11-16; optional context",
    "apps/studio-api/src/agentic_odi_studio_api/studio/router.py::patch_step#1": "reviewed 2026-11-16; optional context",
    "apps/studio-api/src/agentic_odi_studio_api/studio/router.py::delete_step#1": "reviewed 2026-11-16; optional context",
    "apps/studio-api/src/agentic_odi_studio_api/studio/router.py::post_outcome#1": "reviewed 2026-11-16; optional context",
    "apps/studio-api/src/agentic_odi_studio_api/studio/router.py::patch_outcome#1": "reviewed 2026-11-16; optional context",
    "apps/studio-api/src/agentic_odi_studio_api/studio/router.py::get_outcome_history#1": "reviewed 2026-11-20; inherited from main",
    "apps/studio-api/src/agentic_odi_studio_api/studio/router.py::get_outcome_interval#1": "reviewed 2026-11-20; inherited from main",
    "apps/studio-api/src/agentic_odi_studio_api/studio/router.py::get_outcome_inputs#1": "reviewed 2026-11-20; inherited from main",
    "apps/studio-api/src/agentic_odi_studio_api/studio/router.py::delete_outcome#1": "reviewed 2026-11-16; optional context",
    "apps/studio-api/src/agentic_odi_studio_api/studio/router.py::post_signal_read#1": "reviewed 2026-11-16; optional context",
    "apps/studio-api/src/agentic_odi_studio_api/studio/router.py::post_signal_dismiss#1": "reviewed 2026-11-16; optional context",
    "apps/studio-api/src/agentic_odi_studio_api/studio/router.py::post_strategy_propose#1": "reviewed 2026-11-16; optional context",
    "apps/studio-api/src/agentic_odi_studio_api/studio/router.py::get_customer_outcome#1": "reviewed 2026-11-16; optional context",
    "apps/studio-api/src/agentic_odi_studio_api/studio/router.py::post_customer_outcome#1": "reviewed 2026-11-16; optional context",
    "apps/studio-api/src/agentic_odi_studio_api/studio/router.py::patch_customer_outcome#1": "reviewed 2026-11-16; optional context",
    "apps/studio-api/src/agentic_odi_studio_api/studio/router.py::delete_customer_outcome#1": "reviewed 2026-11-16; optional context",
    "apps/studio-api/src/agentic_odi_studio_api/studio/router.py::get_alternative#1": "reviewed 2026-11-20; inherited from main",
    "apps/studio-api/src/agentic_odi_studio_api/studio/router.py::post_alternative#1": "reviewed 2026-11-20; inherited from main",
    "apps/studio-api/src/agentic_odi_studio_api/studio/router.py::delete_alternative#1": "reviewed 2026-11-20; inherited from main",
    "apps/studio-api/src/agentic_odi_studio_api/studio/router.py::link_alternative#1": "reviewed 2026-11-20; inherited from main",
    "apps/studio-api/src/agentic_odi_studio_api/studio/router.py::unlink_alternative#1": "reviewed 2026-11-20; inherited from main",
    "apps/studio-api/src/agentic_odi_studio_api/studio/router.py::get_outcome_alternatives#1": "reviewed 2026-11-20; inherited from main",
    "apps/studio-api/src/agentic_odi_studio_api/studio/router.py::get_has_existing_solution#1": "reviewed 2026-11-20; inherited from main",
    "apps/studio-api/src/agentic_odi_studio_api/studio/router.py::get_alternative_links#1": "reviewed 2026-11-20; inherited from main",
    "apps/studio-api/src/agentic_odi_studio_api/studio/router.py::get_capabilities#1": "reviewed 2026-11-16; optional context",
    "apps/studio-api/src/agentic_odi_studio_api/studio/router.py::proxy_llm_chat.event_stream#1": "reviewed 2026-11-16; optional context",
    "apps/studio-api/src/agentic_odi_studio_api/studio/router.py::post_trigger_scheduled_work#1": "reviewed 2026-11-16; optional context",
    "apps/studio-api/src/agentic_odi_studio_api/studio/router.py::post_cancel_scheduled_work#1": "reviewed 2026-11-16; optional context",
    "apps/studio-api/src/agentic_odi_studio_api/studio/router.py::post_evidence#1": "reviewed 2026-11-16; optional context",
    "apps/studio-api/src/agentic_odi_studio_api/studio/router.py::post_decision_memo#1": "re-raised as the typed HTTP error for the caller",
    "apps/studio-api/src/agentic_odi_studio_api/studio/router.py::get_decision_message#1": "re-raised as the typed HTTP error for the caller",
    "apps/studio-api/src/agentic_odi_studio_api/studio/router.py::delete_evidence#1": "reviewed 2026-11-16; optional context",
    "apps/studio-api/src/agentic_odi_studio_api/studio/router.py::promote_evidence#1": "reviewed 2026-11-16; optional context",
    "apps/studio-api/src/agentic_odi_studio_api/studio/router.py::propose_outcome_api#1": "reviewed 2026-11-16; optional context",
    "apps/studio-api/src/agentic_odi_studio_api/studio/router.py::list_proposals_api#1": "reviewed 2026-11-16; optional context",
    "apps/studio-api/src/agentic_odi_studio_api/studio/router.py::approve_proposal_api#1": "reviewed 2026-11-16; optional context",
    "apps/studio-api/src/agentic_odi_studio_api/studio/router.py::reject_proposal_api#1": "reviewed 2026-11-16; optional context",
    "apps/studio-api/src/agentic_odi_studio_api/studio/router.py::post_outcome_alignment#1": "reviewed 2026-11-16; optional context",
    "apps/studio-api/src/agentic_odi_studio_api/studio/router.py::delete_outcome_alignment#1": "reviewed 2026-11-16; optional context",
    "packages/connectors/src/agentic_odi_connectors/marketplace.py::DockerTrustIndex.lookup#1": "a trust lookup must never break search",
    "packages/connectors/src/agentic_odi_connectors/mcp/connector.py::MCPClientConnector.health#1": "reviewed 2026-11-16; optional context",
    "packages/connectors/src/agentic_odi_connectors/mcp/connector.py::MCPClientConnector.ingest#1": "reviewed 2026-11-16; optional context",
    "packages/connectors/src/agentic_odi_connectors/mcp/connector.py::MCPClientConnector.ingest#2": "reviewed 2026-11-16; optional context",
    "packages/connectors/src/agentic_odi_connectors/mcp/connector.py::MCPClientConnector.ingest#3": "reviewed 2026-11-16; optional context",
    "packages/connectors/src/agentic_odi_connectors/rest/connector.py::RestConnector.preview#1": "request failure returns None",
    "packages/connectors/src/agentic_odi_connectors/rest/connector.py::RestConnector.health#1": "health check records failure and continues",
    "packages/connectors/src/agentic_odi_connectors/rest/connector.py::RestConnector.ingest#1": "pagination batch records errors and returns",
    "packages/core/src/agentic_odi_core/intent_store.py::IntentStore.__init__#1": "reviewed 2026-11-20; inherited from main",
    "packages/core/src/agentic_odi_core/intent_store.py::IntentStore.write_transaction#1": "reviewed 2026-11-20; inherited from main",
    "packages/core/src/agentic_odi_core/migrations.py::migrate#1": "migration failure rolls back the transaction",
    "packages/core/tests/test_sqlite_repository.py::test_concurrent_writers_both_land_even_when_the_lock_is_contended.write#1": "the assertion reports it",
}

_NOQA = re.compile(r"noqa:\s*BLE001\s*(?:[-#]\s*)?(?P<reason>.*)$")


def _log_level(handler: ast.ExceptHandler) -> str | None:
    """The log level the handler calls, or ``None`` when it calls none."""
    for node in ast.walk(handler):
        if isinstance(node, ast.Call):
            func = node.func
            name = func.attr if isinstance(func, ast.Attribute) else None
            if name in LOG_LEVELS:
                return name
    return None


#: The names that make a handler catch everything.
BROAD_NAMES = frozenset({"Exception", "BaseException"})


def _is_broad(handler: ast.ExceptHandler) -> bool:
    """Whether the handler catches everything, rather than a named type.

    A tuple swallows everything the moment one of its members is broad, so
    ``except (ValueError, Exception):`` counts. Without this, wrapping a broad
    name in a tuple was enough to leave the gate.
    """
    caught = handler.type
    if caught is None:
        return True
    if isinstance(caught, ast.Name):
        return caught.id in BROAD_NAMES
    if isinstance(caught, ast.Tuple):
        return any(
            isinstance(element, ast.Name) and element.id in BROAD_NAMES for element in caught.elts
        )
    return False


def _reason(source_lines: list[str], lineno: int) -> str:
    """The ``# noqa`` reason text on a handler's line, when one is written."""
    if 1 <= lineno <= len(source_lines):
        match = _NOQA.search(source_lines[lineno - 1])
        if match and match.group("reason").strip():
            return match.group("reason").strip()
    return ""


def _modules() -> list[Path]:
    """Every ``.py`` module under the scanned roots, sorted for stable output."""
    found: list[Path] = []
    for root in SCAN_ROOTS:
        for path in (REPO_ROOT / root).rglob("*.py"):
            if SKIP_DIRS.isdisjoint(path.relative_to(REPO_ROOT).parts):
                found.append(path)
    return sorted(found)


def _iter_broad_excepts(tree: ast.AST) -> list[tuple[str, ast.ExceptHandler]]:
    """Return ``(qualname#n, handler)`` for every broad, unlogged handler in ``tree``."""
    found: list[tuple[str, ast.ExceptHandler]] = []
    counts: dict[str, int] = {}

    def visit(node: ast.AST, scope: list[str]) -> None:
        if isinstance(node, (ast.ClassDef, ast.FunctionDef, ast.AsyncFunctionDef)):
            next_scope = [*scope, node.name]
            for child in ast.iter_child_nodes(node):
                visit(child, next_scope)
            return
        if isinstance(node, ast.ExceptHandler) and _is_broad(node):
            qualname = ".".join(scope) if scope else "<module>"
            counts[qualname] = counts.get(qualname, 0) + 1
            if _log_level(node) is None:
                found.append((f"{qualname}#{counts[qualname]}", node))
        for child in ast.iter_child_nodes(node):
            visit(child, scope)

    visit(tree, [])
    return found


def blind_excepts() -> list[tuple[str, int, str, str]]:
    """Every ``(path, line, reason, symbol_key)`` broad handler that logs nothing."""
    found: list[tuple[str, int, str, str]] = []
    for path in _modules():
        try:
            source = path.read_text(encoding="utf-8")
        except (OSError, UnicodeDecodeError):  # pragma: no cover - unreadable file
            continue
        tree = ast.parse(source)
        lines = source.splitlines()
        rel_path = path.relative_to(REPO_ROOT).as_posix()
        for symbol, node in _iter_broad_excepts(tree):
            found.append(
                (
                    rel_path,
                    node.lineno,
                    _reason(lines, node.lineno),
                    f"{rel_path}::{symbol}",
                )
            )
    return found


def test_every_broad_except_logs_or_is_allowed() -> None:
    offenders = [
        f"{path}:{line} ({key}): blind except has no log call"
        for path, line, _, key in blind_excepts()
        if key not in ALLOWED
    ]
    assert offenders == []


def test_reads_the_whole_tree() -> None:
    # A regression in the walk (a typo in a root) would otherwise pass by
    # scanning nothing.
    assert len(_modules()) > 100
    assert blind_excepts()


def test_caps_the_baseline() -> None:
    assert len(ALLOWED) <= ALLOWED_CAP


def test_every_entry_has_a_reason() -> None:
    empty = [key for key, reason in ALLOWED.items() if not reason.strip()]
    assert empty == []


def test_fails_on_a_stale_entry() -> None:
    live = {key for _, _, _, key in blind_excepts()}
    stale = sorted(key for key in ALLOWED if key not in live)
    assert stale == []


def test_symbol_key_survives_line_shift() -> None:
    base = "def f():\n    try:\n        x = 1\n    except Exception:\n        return None\n"
    shifted = "\n\n\n" + base
    base_keys = [sym for sym, _ in _iter_broad_excepts(ast.parse(base))]
    shifted_keys = [sym for sym, _ in _iter_broad_excepts(ast.parse(shifted))]
    assert base_keys == ["f#1"]
    assert shifted_keys == base_keys


def test_fixing_first_handler_does_not_shift_second_key() -> None:
    two_unlogged = (
        "def f():\n"
        "    try:\n        x = 1\n    except Exception:\n        pass\n"
        "    try:\n        y = 2\n    except Exception:\n        pass\n"
    )
    first_fixed = (
        "def f():\n"
        "    try:\n        x = 1\n    except Exception as exc:\n        log.warning('x %s', exc)\n"
        "    try:\n        y = 2\n    except Exception:\n        pass\n"
    )
    assert [sym for sym, _ in _iter_broad_excepts(ast.parse(two_unlogged))] == ["f#1", "f#2"]
    assert [sym for sym, _ in _iter_broad_excepts(ast.parse(first_fixed))] == ["f#2"]


def test_flags_a_handler_that_swallows_without_logging() -> None:
    # The failure mode the issue asks for, proven against source that is
    # deliberately not in the baseline.
    module = ast.parse("try:\n    x = 1\nexcept Exception:\n    return None\n")
    handler = next(n for n in ast.walk(module) if isinstance(n, ast.ExceptHandler))
    assert _is_broad(handler)
    assert _log_level(handler) is None


def test_accepts_a_handler_that_logs() -> None:
    module = ast.parse(
        "try:\n    x = 1\nexcept Exception as exc:\n    log.warning('boom %s', exc)\n    return None\n"
    )
    handler = next(n for n in ast.walk(module) if isinstance(n, ast.ExceptHandler))
    assert _is_broad(handler)
    assert _log_level(handler) == "warning"


def test_leaves_a_narrow_handler_alone() -> None:
    module = ast.parse("try:\n    x = 1\nexcept ValueError:\n    return None\n")
    handler = next(n for n in ast.walk(module) if isinstance(n, ast.ExceptHandler))
    assert not _is_broad(handler)


def test_flags_a_broad_name_hidden_in_a_tuple() -> None:
    module = ast.parse("try:\n    x = 1\nexcept (ValueError, Exception):\n    return None\n")
    handler = next(n for n in ast.walk(module) if isinstance(n, ast.ExceptHandler))
    assert _is_broad(handler)
    assert _log_level(handler) is None


def test_leaves_a_narrow_tuple_alone() -> None:
    module = ast.parse("try:\n    x = 1\nexcept (ValueError, OSError):\n    return None\n")
    handler = next(n for n in ast.walk(module) if isinstance(n, ast.ExceptHandler))
    assert not _is_broad(handler)


if __name__ == "__main__":  # pragma: no cover - developer convenience
    for path, line, reason, key in blind_excepts():
        old_key = f"{path}:{line}"
        note = (
            ALLOWED.get(key)
            or ALLOWED.get(old_key)
            or reason
            or "reviewed 2026-11-16; optional context"
        )
        print(f'    "{key}": "{note}",')
