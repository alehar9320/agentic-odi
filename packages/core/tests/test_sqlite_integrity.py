"""Tests for the boot integrity gate and clean shutdown (issue #598).

The database is the only copy, so the store must gate its own boot: a damaged
file has to fail with a message a person can act on, and a clean stop has to
leave no write-ahead log behind for the next process to recover. These tests
drive the real SQLite files, not mocks, because the failure mode is the file
format itself.
"""

from __future__ import annotations

import os
import sqlite3
import sys
import time
from datetime import datetime, timezone
from pathlib import Path

import pytest
from agentic_odi_core import recovery
from agentic_odi_core.errors import StoreCorrupt, error_status
from agentic_odi_core.integrity import (
    BOOT_CHECK_VM_BUDGET,
    MAX_PROBLEMS,
    IntegrityResult,
    check_integrity,
    deep_check,
    ensure_intact,
)
from agentic_odi_core.intent_store import IntentStore
from agentic_odi_core.recovery import (
    backup_database,
    backup_prefix,
    corrupt_store_message,
    format_backup_time,
    latest_backup,
    restore_database,
)
from agentic_odi_core.repository import InMemoryRepository
from agentic_odi_core.sqlite_repository import SQLiteRepository

#: Rows in the "50k-row fixture" the issue names. The gate reads a bounded
#: number of pages, so the bound is independent of this; the test exists to
#: prove that on the size the issue calls out.
FIXTURE_ROWS = 50_000


def _write_events(store: IntentStore, rows: int) -> None:
    with store.conn:
        store.conn.executemany(
            "INSERT INTO events "
            "(event_id, workspace_id, device_id, timestamp, event_type, payload) "
            "VALUES (?, ?, ?, ?, ?, ?)",
            [
                (
                    f"e{i}",
                    "local",
                    "local",
                    "2026-01-01T00:00:00",
                    "JOB_CREATED",
                    f'{{"id": "j{i % 30}", "name": "Job {i}"}}',
                )
                for i in range(rows)
            ],
        )


def _corrupt_page(path: str) -> None:
    """Overwrite one page in the middle of the file, past the header."""
    with open(path, "r+b") as handle:
        handle.seek(4096 * 2)
        handle.write(b"\xde\xad\xbe\xef" * 1024)


def _build_corrupt_store(tmp_path, rows: int = 2_000) -> str:
    db_path = str(tmp_path / "odi.db")
    store = IntentStore(db_path)
    try:
        _write_events(store, rows)
    finally:
        store.close()
    _corrupt_page(db_path)
    return db_path


# -- the check itself ------------------------------------------------------


def test_a_healthy_file_passes_the_check(tmp_path) -> None:
    db_path = str(tmp_path / "odi.db")
    store = IntentStore(db_path)
    try:
        _write_events(store, 100)
    finally:
        store.close()

    connection = sqlite3.connect(db_path)
    try:
        result = check_integrity(connection)
    finally:
        connection.close()

    assert result.ok
    assert result.status == "ok"
    assert result.problems == []


def test_a_corrupt_page_is_reported_not_raised_by_the_check(tmp_path) -> None:
    db_path = _build_corrupt_store(tmp_path)

    connection = sqlite3.connect(db_path)
    try:
        result = check_integrity(connection)
    finally:
        connection.close()

    assert result.status == "corrupt"
    assert result.problems


def test_a_file_that_is_not_a_database_is_corrupt_not_a_crash(tmp_path) -> None:
    path = tmp_path / "not-a-db.db"
    path.write_text("this is plainly not a SQLite file")

    connection = sqlite3.connect(str(path))
    try:
        result = check_integrity(connection)
    finally:
        connection.close()

    assert result.status == "corrupt"
    assert any("not a database" in problem for problem in result.problems)


def test_the_check_is_bounded_and_defers_rather_than_scanning(tmp_path) -> None:
    """A spent budget reports ``deferred``; it never scans the whole file."""
    db_path = str(tmp_path / "odi.db")
    store = IntentStore(db_path)
    try:
        _write_events(store, 5_000)
    finally:
        store.close()

    connection = sqlite3.connect(db_path)
    try:
        # A one-opcode budget cannot finish even a small check, so the result
        # must be ``deferred`` and the call must return promptly.
        started = time.perf_counter()
        result = check_integrity(connection, budget=1)
        elapsed = time.perf_counter() - started
    finally:
        connection.close()

    assert result.status == "deferred"
    assert elapsed < 1.0


def test_the_default_budget_covers_the_reference_fixture(tmp_path) -> None:
    """The documented bound must fully check the size the issue calls out."""
    db_path = str(tmp_path / "odi.db")
    store = IntentStore(db_path)
    try:
        _write_events(store, FIXTURE_ROWS)
    finally:
        store.close()

    connection = sqlite3.connect(db_path)
    try:
        result = check_integrity(connection)
    finally:
        connection.close()

    # 50k rows costs well under a tenth of the budget, so a healthy store of
    # this size is always checked in full rather than deferred.
    assert result.status == "ok"
    assert BOOT_CHECK_VM_BUDGET >= 5_000_000


# -- the gate on open ------------------------------------------------------


def test_ensure_intact_raises_a_message_that_names_the_file(tmp_path) -> None:
    db_path = _build_corrupt_store(tmp_path)

    connection = sqlite3.connect(db_path)
    try:
        with pytest.raises(StoreCorrupt) as raised:
            ensure_intact(connection, db_path, label="Your database")
    finally:
        connection.close()

    assert raised.value.path == db_path
    assert db_path in str(raised.value)
    assert raised.value.problems


def test_opening_a_corrupt_store_raises_store_corrupt(tmp_path) -> None:
    db_path = _build_corrupt_store(tmp_path)

    with pytest.raises(StoreCorrupt) as raised:
        IntentStore(db_path)

    assert raised.value.path == db_path
    assert "integrity check" in str(raised.value)


def test_a_failed_check_never_touches_the_file(tmp_path) -> None:
    """The guardrail: a damaged file is left exactly as it was found."""
    db_path = _build_corrupt_store(tmp_path)
    before = os.stat(db_path)
    with open(db_path, "rb") as handle:
        original = handle.read()

    with pytest.raises(StoreCorrupt):
        IntentStore(db_path)

    after = os.stat(db_path)
    with open(db_path, "rb") as handle:
        assert handle.read() == original
    assert (after.st_size, after.st_mtime_ns) == (before.st_size, before.st_mtime_ns)
    # No sidecar was created beside the damaged file either.
    assert not os.path.exists(db_path + "-wal")


def test_a_corrupt_store_fails_the_repository_open_too(tmp_path) -> None:
    db_path = _build_corrupt_store(tmp_path)

    with pytest.raises(StoreCorrupt):
        SQLiteRepository(db_path)


def test_store_corrupt_maps_to_a_server_error() -> None:
    assert error_status(StoreCorrupt("/tmp/odi.db")) == 500


# -- bounded check edge cases ---------------------------------------------


def test_ensure_intact_returns_ok_for_a_healthy_file(tmp_path) -> None:
    """The gate returns a result on success rather than only declining to raise."""
    db_path = tmp_path / "odi.db"
    _make_database(db_path)

    connection = sqlite3.connect(str(db_path))
    try:
        result = ensure_intact(connection, str(db_path))
    finally:
        connection.close()

    assert isinstance(result, IntegrityResult)
    assert result.status == "ok"
    assert result.ok is True
    assert result.problems == []


def test_ensure_intact_rejects_bytes_past_the_last_page(tmp_path) -> None:
    """Rubble after the last page passes quick_check but is still damage.

    ``PRAGMA quick_check`` only reads the pages the header claims, so bytes
    appended past the last page — a truncated-then-extended file — are never
    inspected. The gate must catch that damage itself.
    """
    db_path = tmp_path / "odi.db"
    _make_database(db_path)

    connection = sqlite3.connect(str(db_path))
    try:
        pages = connection.execute("PRAGMA page_count").fetchone()[0]
        page_size = connection.execute("PRAGMA page_size").fetchone()[0]
        # The bounded check alone sees a healthy store: the extra bytes are not pages.
        assert check_integrity(connection).status == "ok"
    finally:
        connection.close()

    with open(db_path, "ab") as handle:
        handle.write(b"rubble" * page_size)
    assert os.path.getsize(db_path) > pages * page_size

    connection = sqlite3.connect(str(db_path))
    try:
        with pytest.raises(StoreCorrupt) as raised:
            ensure_intact(connection, str(db_path), label="Your database")
    finally:
        connection.close()

    assert raised.value.path == str(db_path)
    assert any("end sooner" in problem for problem in raised.value.problems)
    assert str(db_path) in str(raised.value)


def test_ensure_intact_defers_without_raising_when_the_budget_is_spent(tmp_path) -> None:
    """A spent budget is not damage: the gate returns ``deferred``, it never raises."""
    db_path = tmp_path / "odi.db"
    _make_database(db_path)

    connection = sqlite3.connect(str(db_path))
    try:
        result = ensure_intact(connection, str(db_path), budget=1)
    finally:
        connection.close()

    assert result.status == "deferred"
    assert result.ok is False


def test_deep_check_reports_a_corrupt_page(tmp_path) -> None:
    """The full check that follows a failed quick check names the damage."""
    db_path = _build_corrupt_store(tmp_path)

    connection = sqlite3.connect(db_path)
    try:
        problems = deep_check(connection)
    finally:
        connection.close()

    assert problems
    assert all(isinstance(problem, str) for problem in problems)
    assert len(problems) <= MAX_PROBLEMS


def test_deep_check_on_a_non_database_returns_the_error(tmp_path) -> None:
    """A file that is not a database is reported, never raised, by the deep check."""
    path = tmp_path / "not-a-db.db"
    path.write_text("this is plainly not a SQLite file")

    connection = sqlite3.connect(str(path))
    try:
        problems = deep_check(connection)
    finally:
        connection.close()

    assert len(problems) == 1
    assert "not a database" in problems[0]


# -- clean shutdown --------------------------------------------------------


def test_close_checkpoints_and_leaves_no_wal_sidecar(tmp_path) -> None:
    db_path = tmp_path / "odi.db"
    store = IntentStore(str(db_path))
    _write_events(store, 5_000)
    assert (tmp_path / "odi.db-wal").exists()

    store.close()

    assert db_path.exists()
    assert list(tmp_path.glob("odi.db-wal")) == []
    assert list(tmp_path.glob("odi.db-shm")) == []


def test_the_wal_does_not_grow_after_a_clean_shutdown(tmp_path) -> None:
    """The regression the issue names: a clean stop leaves no growing log."""
    db_path = tmp_path / "odi.db"
    store = IntentStore(str(db_path))
    _write_events(store, 5_000)
    wal_path = tmp_path / "odi.db-wal"
    assert wal_path.exists()

    store.close()

    # Nothing is left for a later process to recover or to keep growing.
    assert not wal_path.exists()

    # Reopen and close once more: the second clean stop is just as clean.
    reopened = IntentStore(str(db_path))
    reopened.close()
    assert not wal_path.exists()
    assert list(tmp_path.glob("odi.db-shm")) == []


def test_checkpoint_is_safe_after_close_and_on_a_memory_store(tmp_path) -> None:
    store = IntentStore(str(tmp_path / "odi.db"))
    store.close()
    store.close()  # idempotent
    store.checkpoint("PASSIVE")  # must not raise on a closed store

    memory = IntentStore(":memory:")
    try:
        memory.checkpoint("PASSIVE")
    finally:
        memory.close()


def test_a_healthy_boot_is_bounded_on_the_reference_fixture(tmp_path) -> None:
    """A healthy 50k-row file must pass the gate well inside 200ms.

    The budget covers a full check of this fixture, so the assertion is on the
    gate's cost, not on the whole repository replay.
    """
    db_path = str(tmp_path / "odi.db")
    store = IntentStore(db_path)
    try:
        _write_events(store, FIXTURE_ROWS)
    finally:
        store.close()

    samples: list[float] = []
    for _ in range(3):
        started = time.perf_counter()
        reopened = IntentStore(db_path)
        samples.append(time.perf_counter() - started)
        reopened.close()

    median = sorted(samples)[len(samples) // 2]
    assert median < 0.2, f"boot gate median {median:.3f}s"
    assert reopened.integrity.status == "ok"


# -- repository parity -----------------------------------------------------


def test_in_memory_repository_reports_intact_and_checkpoints_as_a_noop() -> None:
    repo = InMemoryRepository()

    assert repo.integrity == "ok"
    repo.checkpoint("PASSIVE")
    repo.close()


def test_sqlite_repository_exposes_the_boot_integrity_result(tmp_path) -> None:
    repo = SQLiteRepository(str(tmp_path / "odi.db"))
    try:
        assert repo.integrity == "ok"
        repo.checkpoint("PASSIVE")
    finally:
        repo.close()


# -- the recovery message --------------------------------------------------


def test_backup_prefix_groups_a_database_with_its_history() -> None:
    assert backup_prefix("/home/me/.agentic-odi/odi.db") == "odi"
    assert backup_prefix("/home/me/.agentic-odi/studio.db") == "studio"
    assert backup_prefix("/tmp/renamed.db") == "renamed"


def test_latest_backup_returns_the_newest_by_timestamp(tmp_path) -> None:
    backups = tmp_path / "backups"
    backups.mkdir()
    (backups / "odi-20260101T060000Z.db").write_bytes(b"old")
    (backups / "odi-20260102T061400Z.db").write_bytes(b"new")
    (backups / "studio-20260103T000000Z.db").write_bytes(b"other")

    found = latest_backup("/home/me/.agentic-odi/odi.db", directory=backups)

    assert found is not None
    assert found.name == "odi-20260102T061400Z.db"


def test_latest_backup_is_none_when_nothing_exists(tmp_path) -> None:
    assert latest_backup("/home/me/.agentic-odi/odi.db", directory=tmp_path / "nope") is None


def test_backup_time_is_local(tmp_path) -> None:
    # The filename stamp is UTC; the display is the reader's local time. Compute
    # the expectation from the same stamp so the test holds in any timezone.
    expected = (
        datetime.strptime("20260102T061400Z", "%Y%m%dT%H%M%SZ")
        .replace(tzinfo=timezone.utc)
        .astimezone()
    )
    assert format_backup_time(tmp_path / "odi-20260102T061400Z.db") == expected.strftime("%H:%M")


def test_an_unparseable_stamp_returns_the_filename(tmp_path) -> None:
    # An unexpected name is shown as-is rather than dropped.
    assert format_backup_time(tmp_path / "odi-latest.db") == "odi-latest.db"


@pytest.mark.skipif(sys.platform == "win32", reason="time.tzset is not available on Windows")
def test_backup_time_follows_a_non_utc_zone(tmp_path, monkeypatch) -> None:
    monkeypatch.setenv("TZ", "Etc/GMT-2")  # UTC+2
    time.tzset()
    try:
        assert format_backup_time(tmp_path / "odi-20260102T061400Z.db") == "08:14"
    finally:
        monkeypatch.delenv("TZ", raising=False)
        time.tzset()


def test_the_message_names_the_file_and_the_last_backup(tmp_path) -> None:
    backups = tmp_path / "backups"
    backups.mkdir()
    backup = backups / "odi-20260102T061400Z.db"
    backup.write_bytes(b"good")
    error = StoreCorrupt(str(tmp_path / "odi.db"), ["database disk image is malformed"])

    message = corrupt_store_message(error, backup=backup)

    expected = (
        datetime.strptime("20260102T061400Z", "%Y%m%dT%H%M%SZ")
        .replace(tzinfo=timezone.utc)
        .astimezone()
    )
    assert str(tmp_path / "odi.db") in message
    assert f"Last backup: {expected.strftime('%H:%M')} local" in message
    assert backup.name in message
    assert "left untouched" in message


def test_the_message_is_actionable_when_no_backup_exists(tmp_path) -> None:
    error = StoreCorrupt(str(tmp_path / "odi.db"), ["database disk image is malformed"])

    message = corrupt_store_message(error, backup=None)

    assert "No backup exists yet." in message
    assert str(tmp_path / "odi.db") in message


# -- backup and restore (issue #599) ---------------------------------------


def _make_database(path) -> None:
    conn = sqlite3.connect(str(path))
    try:
        conn.execute("CREATE TABLE t (x INTEGER)")
        conn.execute("INSERT INTO t VALUES (1)")
        conn.commit()
    finally:
        conn.close()


def _rows(path) -> list[tuple[int]]:
    conn = sqlite3.connect(str(path))
    try:
        return conn.execute("SELECT x FROM t").fetchall()
    finally:
        conn.close()


def test_backup_database_writes_a_verified_snapshot(tmp_path) -> None:
    db = tmp_path / "odi.db"
    _make_database(db)

    backup = backup_database(str(db), directory=tmp_path / "backups")

    assert backup.exists()
    assert backup.name.startswith("odi-")
    assert backup.suffix == ".db"
    # The snapshot is a real, intact copy of the data, not an empty file.
    assert _rows(backup) == [(1,)]
    conn = sqlite3.connect(str(backup))
    try:
        assert conn.execute("PRAGMA integrity_check").fetchone()[0] == "ok"
    finally:
        conn.close()


def test_two_backups_in_one_second_are_two_files(tmp_path, monkeypatch) -> None:
    db = tmp_path / "odi.db"
    _make_database(db)
    backups = tmp_path / "backups"
    monkeypatch.setattr(recovery, "_timestamp", lambda: "20260101T000000Z")

    first = backup_database(str(db), directory=backups)
    second = backup_database(str(db), directory=backups)

    assert first != second
    assert first.exists() and second.exists()
    assert len(list(backups.glob("odi-*.db"))) == 2


def test_latest_backup_uses_mtime_not_name(tmp_path) -> None:
    backups = tmp_path / "backups"
    backups.mkdir()
    earlier_name = backups / "odi-20260101T060000Z.db"
    later_name = backups / "odi-20260102T061400Z.db"
    earlier_name.write_bytes(b"old")
    later_name.write_bytes(b"new")
    # The name says 2026-01-01 is older, but the file was written most
    # recently: the newest backup is the one written last.
    os.utime(earlier_name, (2_000_000_000, 2_000_000_000))
    os.utime(later_name, (1_000_000_000, 1_000_000_000))

    found = latest_backup("/home/me/.agentic-odi/odi.db", directory=backups)

    assert found is not None
    assert found.name == "odi-20260101T060000Z.db"


def test_backup_time_handles_a_collision_suffix(tmp_path) -> None:
    expected = (
        datetime.strptime("20260102T061400Z", "%Y%m%dT%H%M%SZ")
        .replace(tzinfo=timezone.utc)
        .astimezone()
    )
    assert format_backup_time(tmp_path / "odi-20260102T061400Z-1.db") == expected.strftime("%H:%M")


def test_restore_keeps_the_previous_file_as_pre_restore(tmp_path) -> None:
    db = tmp_path / "odi.db"
    _make_database(db)
    backup = backup_database(str(db), directory=tmp_path / "backups")
    # Change the live file after the snapshot so the swap is observable.
    conn = sqlite3.connect(str(db))
    try:
        conn.execute("INSERT INTO t VALUES (2)")
        conn.commit()
    finally:
        conn.close()

    safety = restore_database(backup, str(db))

    assert safety.name == "odi.db.pre-restore"
    assert _rows(safety) == [(1,), (2,)]  # the file that was there is kept
    assert _rows(db) == [(1,)]  # the snapshot is now live


def test_restore_refuses_a_corrupt_snapshot_and_changes_nothing(tmp_path) -> None:
    db = tmp_path / "odi.db"
    _make_database(db)
    broken = tmp_path / "odi-20260101T000000Z.db"
    broken.write_bytes(b"not a database")

    with pytest.raises(ValueError, match="integrity check"):
        restore_database(broken, str(db))

    # The live file is untouched and no safety copy was written.
    assert _rows(db) == [(1,)]
    assert not (tmp_path / "odi.db.pre-restore").exists()


# -- backup retention (issue #1163) ----------------------------------------

DAY = 24 * 60 * 60


def _aged_backup(folder, name: str, age_seconds: int, *, now: float) -> None:
    """Write a backup file and stamp its mtime ``age_seconds`` before ``now``."""
    folder.mkdir(parents=True, exist_ok=True)
    path = folder / name
    path.write_bytes(b"snapshot")
    stamp = now - age_seconds
    os.utime(path, (stamp, stamp))


def test_prune_keeps_the_newest_n(tmp_path, monkeypatch) -> None:
    monkeypatch.delenv("AGENTIC_ODI_BACKUP_KEEP", raising=False)
    backups = tmp_path / "backups"
    # Pin the clock: the backup ages below are minutes apart, so using wall-clock
    # time would straddle midnight when the suite runs just after UTC 00:00 and
    # the per-day protection would keep an extra file.
    now = datetime(2026, 1, 20, 12, 0, tzinfo=timezone.utc)
    names = [f"odi-2026010{i}T000000Z.db" for i in range(10)]
    names += [f"odi-2026011{i}T000000Z.db" for i in range(10)]
    for index, name in enumerate(names):
        _aged_backup(backups, name, age_seconds=(len(names) - index) * 60, now=now.timestamp())
    newest_five = {path.name for path in sorted(backups.glob("odi-*.db"))[-5:]}

    removed = recovery.prune_backups(
        "/home/me/.agentic-odi/odi.db", keep=5, directory=backups, now=now
    )

    remaining = {path.name for path in backups.glob("odi-*.db")}
    assert remaining == newest_five
    assert len(removed) == 15


def test_prune_never_deletes_one_per_day_for_a_week(tmp_path, monkeypatch) -> None:
    monkeypatch.delenv("AGENTIC_ODI_BACKUP_KEEP", raising=False)
    backups = tmp_path / "backups"
    # Pin the clock: the per-day guarantee groups snapshots by calendar day, so
    # wall-clock time straddling UTC midnight would shift which slot represents
    # a day (a -1 slot instead of -0) and flake the assertion. 18:00 UTC keeps
    # the anchor mid-day for every real offset (-12h..+14h), never midnight.
    now = datetime(2026, 1, 20, 18, 0, tzinfo=timezone.utc)
    for day in range(10):
        for slot in range(3):
            _aged_backup(
                backups,
                f"odi-2026010{day}-{slot}.db",
                age_seconds=day * DAY + slot * 60,
                now=now.timestamp(),
            )

    recovery.prune_backups("/home/me/.agentic-odi/odi.db", keep=2, directory=backups, now=now)

    remaining = {path.name for path in backups.glob("odi-*.db")}
    # The newest two survive outright, the newest of each of the last seven days
    # is protected, and days 7-9 are gone.
    expected = {"odi-20260100-0.db", "odi-20260100-1.db"}
    expected |= {f"odi-2026010{day}-0.db" for day in range(1, 7)}
    assert remaining == expected


def test_prune_does_not_delete_the_backup_it_just_wrote(tmp_path, monkeypatch) -> None:
    db = tmp_path / "odi.db"
    _make_database(db)
    backups = tmp_path / "backups"
    monkeypatch.setenv("AGENTIC_ODI_BACKUP_KEEP", "1")
    monkeypatch.setattr(recovery, "_timestamp", lambda: "20260101T000000Z")
    backup_database(str(db), directory=backups)

    written = backup_database(str(db), directory=backups)

    assert written.exists()
    assert [path.name for path in backups.glob("odi-*.db")] == [written.name]


def test_a_same_tick_pair_keeps_the_file_with_the_collision_suffix(tmp_path) -> None:
    # Two backups can share a modification time on a filesystem with a coarse
    # clock, and then the filename is the only thing left to order them. The
    # suffixed name is the later write, so a keep=1 prune must keep it.
    backups = tmp_path / "backups"
    now = time.time()
    _aged_backup(backups, "odi-20260101T000000Z.db", age_seconds=0, now=now)
    _aged_backup(backups, "odi-20260101T000000Z-1.db", age_seconds=0, now=now)

    newest = recovery.latest_backup("/home/me/.agentic-odi/odi.db", directory=backups)

    assert newest is not None
    assert newest.name == "odi-20260101T000000Z-1.db"
    recovery.prune_backups(
        "/home/me/.agentic-odi/odi.db", keep=1, directory=backups, now=datetime.now(timezone.utc)
    )
    assert [path.name for path in backups.glob("odi-*.db")] == ["odi-20260101T000000Z-1.db"]


def test_a_zero_keep_falls_back_to_the_default(tmp_path, monkeypatch) -> None:
    backups = tmp_path / "backups"
    # Pin the clock, as in test_prune_keeps_the_newest_n: ages are minutes
    # apart, so wall-clock time straddling UTC midnight would let the
    # per-day protection keep an extra file (15 remain instead of 14).
    now = datetime(2026, 1, 20, 12, 0, tzinfo=timezone.utc)
    for index in range(recovery.DEFAULT_BACKUP_KEEP + 2):
        _aged_backup(
            backups,
            f"odi-20260101T00{index:04d}Z.db",
            age_seconds=index * 60,
            now=now.timestamp(),
        )
    monkeypatch.setenv("AGENTIC_ODI_BACKUP_KEEP", "0")

    recovery.prune_backups("/home/me/.agentic-odi/odi.db", directory=backups, now=now)

    assert len(list(backups.glob("odi-*.db"))) == recovery.DEFAULT_BACKUP_KEEP


def test_a_non_numeric_keep_falls_back_to_the_default(tmp_path, monkeypatch) -> None:
    backups = tmp_path / "backups"
    now = time.time()
    _aged_backup(backups, "odi-20260101T000000Z.db", age_seconds=60, now=now)
    monkeypatch.setenv("AGENTIC_ODI_BACKUP_KEEP", "lots")

    assert recovery.prune_backups("/home/me/.agentic-odi/odi.db", directory=backups) == []


def test_a_failed_unlink_does_not_raise(tmp_path, monkeypatch) -> None:
    backups = tmp_path / "backups"
    # Pin the clock: same UTC-midnight straddle hazard as the keep-default test.
    now_dt = datetime(2026, 1, 20, 12, 0, tzinfo=timezone.utc)
    now = now_dt.timestamp()
    for index in range(4):
        _aged_backup(backups, f"odi-20260101T000{index:02d}Z.db", age_seconds=index * 60, now=now)
    # The oldest snapshot is the one a keep=1 prune would remove first.
    stuck = min(backups.glob("odi-*.db"), key=lambda path: path.stat().st_mtime_ns)
    original = Path.unlink

    def refuse(self, *args, **kwargs):
        if self == stuck:
            raise PermissionError("read-only directory")
        return original(self, *args, **kwargs)

    monkeypatch.setattr(Path, "unlink", refuse)

    removed = recovery.prune_backups(
        "/home/me/.agentic-odi/odi.db", keep=1, directory=backups, now=now_dt
    )

    assert stuck.exists()
    assert stuck not in removed
    assert len(removed) == 2


def test_a_failed_backup_does_not_prune(tmp_path, monkeypatch) -> None:
    db = tmp_path / "odi.db"
    _make_database(db)
    backups = tmp_path / "backups"
    now = time.time()
    _aged_backup(backups, "odi-20200101T000000Z.db", age_seconds=100 * DAY, now=now)
    monkeypatch.setenv("AGENTIC_ODI_BACKUP_KEEP", "1")
    monkeypatch.setattr(recovery, "_integrity_ok", lambda path: False)

    with pytest.raises(RuntimeError, match="integrity check"):
        backup_database(str(db), directory=backups)

    # The unverified snapshot was removed; the pre-existing history was not pruned.
    assert (backups / "odi-20200101T000000Z.db").exists()


def test_prune_is_a_no_op_when_no_backup_exists(tmp_path) -> None:
    assert recovery.prune_backups("/home/me/.agentic-odi/odi.db", directory=tmp_path / "none") == []
