import re
from concurrent.futures import ThreadPoolExecutor

import pytest

from backend.core import db as sqlite_gateway
from backend.core import hlc
from backend.core.db import SYNC_TABLES, Database


def test_migration_creates_frozen_tables_and_does_not_back_up_a_fresh_db(settings):
    database = Database(settings.data_dir / "daam.db")
    database.initialize()
    with database.read() as reader:
        assert reader.execute("PRAGMA user_version").fetchone() == (1,)
        tables = dict(reader.execute("SELECT name, sql FROM sqlite_master WHERE type = 'table'"))
        assert set(tables) == {*SYNC_TABLES, "app_state", "daily_usage", "backup_history"}
        for table in SYNC_TABLES:
            sql = tables[table]
            assert "TEXT PRIMARY KEY" in sql
            assert "AUTOINCREMENT" not in sql
            assert "updated_hlc TEXT NOT NULL" in sql
            assert "device_id TEXT NOT NULL" in sql
            assert "deleted_at TEXT" in sql
        indexes = {
            row[0]
            for row in reader.execute(
                "SELECT name FROM sqlite_master WHERE type = 'index' AND name LIKE 'idx_%'"
            )
        }
        assert indexes == {
            "idx_tasks_active_status_due",
            "idx_time_blocks_active_range",
            "idx_routines_active",
            "idx_habit_ledger_routine_date",
            "idx_shared_facts_active_exp",
            "idx_chat_logs_char_hlc",
        }
    assert re.fullmatch(r"dev_[0-9a-f]{12}", database.device_id)
    assert not database.path.with_suffix(".db.bak").exists()


def test_m0_upgrade_backs_up_existing_data_once(settings):
    settings.data_dir.mkdir()
    database = Database(settings.data_dir / "daam.db")
    with database.write() as connection:
        connection.execute("CREATE TABLE old (value TEXT)")
        connection.execute("INSERT INTO old VALUES ('preserved')")
    database.initialize()
    backup = Database(database.path.with_suffix(".db.bak"))
    with backup.read() as reader:
        assert reader.execute("PRAGMA user_version").fetchone() == (0,)
        assert reader.execute("SELECT value FROM old").fetchall() == [("preserved",)]
    with database.read() as reader:
        assert reader.execute("SELECT value FROM old").fetchall() == [("preserved",)]
    reopened = Database(database.path)
    reopened.initialize()
    assert reopened.device_id == database.device_id == database.get_state("device_id")
    with backup.read() as reader:
        assert reader.execute("PRAGMA user_version").fetchone() == (0,)


def test_migration_rolls_back_on_failure_and_refuses_a_future_schema(settings, monkeypatch):
    settings.data_dir.mkdir()
    database = Database(settings.data_dir / "daam.db")
    with database.write() as connection:
        connection.execute("CREATE TABLE old (value TEXT)")
    migration = settings.data_dir / "broken.sql"
    migration.write_text("CREATE TABLE should_roll_back (id TEXT);\nSELECT ", encoding="utf-8")
    with monkeypatch.context() as patch:
        patch.setattr(sqlite_gateway, "MIGRATION", migration)
        with pytest.raises(RuntimeError, match="Incomplete DAAM migration"):
            database.initialize()
    with database.read() as reader:
        assert reader.execute("PRAGMA user_version").fetchone() == (0,)
        assert reader.execute("SELECT name FROM sqlite_master WHERE type='table'").fetchall() == [
            ("old",),
        ]
    with database.write() as connection:
        connection.execute("PRAGMA user_version = 2")
    with pytest.raises(RuntimeError, match="newer than supported"):
        database.initialize()


def test_hlc_recovers_from_sync_tables_and_persisted_state(settings, monkeypatch):
    monkeypatch.setattr(hlc, "time_ns", lambda: 0)
    database = Database(settings.data_dir / "daam.db")
    database.initialize()
    with database.write() as connection:
        connection.execute(
            "INSERT INTO shared_facts (fact_key, category, content, updated_hlc, device_id) "
            "VALUES (?, ?, ?, ?, ?)",
            ("old", "test", "test", "2000000000000-0001-remote", "remote"),
        )
        connection.execute(
            "INSERT INTO character_chat_logs "
            "(id, character_id, role, content, created_at, updated_hlc, device_id) VALUES "
            "('id', 'sample', 'user', 'hello', '2026-12-07', '2000000000000-9999-remote', 'remote')"
        )

    reopened = Database(database.path)
    reopened.initialize()
    assert reopened.device_id == database.device_id
    with reopened.write() as connection:
        first = reopened.next_hlc(connection)
        assert first == f"2000000000001-0000-{reopened.device_id}"
    newer = Database(database.path)
    newer.initialize()
    with newer.write() as connection:
        second = newer.next_hlc(connection)
    with reopened.write() as connection:
        third = reopened.next_hlc(connection)
    assert first < second < third == newer.get_state("last_hlc")


def test_hlc_is_unique_when_the_wall_clock_moves_backward(monkeypatch):
    monkeypatch.setattr(hlc, "time_ns", lambda: 1_700_000_000_000_000_000)
    clock = hlc.HybridLogicalClock("dev_local")
    previous = clock.next()
    monkeypatch.setattr(hlc, "time_ns", lambda: 0)
    with ThreadPoolExecutor(max_workers=4) as workers:
        timestamps = list(workers.map(lambda _: clock.next(), range(64)))
    assert len(set(timestamps)) == 64
    assert min(timestamps) > previous
    assert max(timestamps) == "1700000000000-0064-dev_local"
