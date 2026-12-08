"""Own SQLite connections and serialize DAAM write transactions."""

import json
import sqlite3
from collections.abc import Iterator
from contextlib import closing, contextmanager
from datetime import UTC, datetime
from pathlib import Path
from tempfile import NamedTemporaryFile
from threading import Lock
from uuid import uuid4

from backend.core.hlc import HybridLogicalClock

SCHEMA_VERSION = 1
MIGRATION = Path(__file__).with_name("migrations") / "0001_init.sql"
SYNC_TABLES = (
    "tasks",
    "time_blocks",
    "routines",
    "habit_ledger",
    "shared_facts",
    "character_chat_logs",
)
_write_lock = Lock()


class Database:
    def __init__(self, path: Path):
        self.path = path

    @contextmanager
    def _connection(self, *, path: Path | None = None) -> Iterator[sqlite3.Connection]:
        with closing(sqlite3.connect(path or self.path, isolation_level=None)) as connection:
            connection.execute("PRAGMA foreign_keys = ON")
            connection.execute("PRAGMA busy_timeout = 5000")
            connection.execute("PRAGMA synchronous = NORMAL")
            yield connection

    def initialize(self) -> None:
        self.path.parent.mkdir(parents=True, exist_ok=True)
        with _write_lock:
            existed = self.path.is_file()
            with self._connection() as connection, connection:
                if connection.execute("PRAGMA journal_mode = WAL").fetchone()[0] != "wal":
                    raise RuntimeError("DAAM database requires SQLite WAL mode")
                connection.execute("BEGIN IMMEDIATE")
                version = connection.execute("PRAGMA user_version").fetchone()[0]
                if version > SCHEMA_VERSION:
                    raise RuntimeError(f"DAAM database schema {version} is newer than supported")
                if version < SCHEMA_VERSION:
                    if existed:
                        self._backup_before_upgrade()
                    self._migrate(connection)

                device_id = self._read_state(connection, "device_id")
                if device_id is None:
                    device_id = f"dev_{uuid4().hex[:12]}"
                    self._write_state(connection, "device_id", device_id)
                table_maxima = " UNION ALL ".join(
                    f"SELECT MAX(updated_hlc) AS hlc FROM {table}" for table in SYNC_TABLES
                )
                high_water = connection.execute(
                    f"SELECT MAX(hlc) FROM ({table_maxima})"
                ).fetchone()[0]
                saved_hlc = self._read_state(connection, "last_hlc")
                clock = HybridLogicalClock(device_id, max(high_water or "", saved_hlc or ""))

            self._clock = clock

    def _backup_before_upgrade(self) -> None:
        backup = self.path.with_suffix(self.path.suffix + ".bak")
        with NamedTemporaryFile(dir=backup.parent, prefix=backup.name + ".", delete=False) as temp:
            staging = Path(temp.name)
        try:
            # A second connection sees committed pages, including committed WAL contents.
            with self._connection() as source, self._connection(path=staging) as target:
                source.backup(target)
                if target.execute("PRAGMA quick_check").fetchall() != [("ok",)]:
                    raise RuntimeError("DAAM pre-upgrade backup failed quick_check")
            staging.replace(backup)
        finally:
            staging.unlink(missing_ok=True)

    @staticmethod
    def _migrate(connection: sqlite3.Connection) -> None:
        # executescript would commit the open transaction on Python 3.12.
        statement = ""
        for line in MIGRATION.read_text(encoding="utf-8").splitlines(keepends=True):
            statement += line
            if sqlite3.complete_statement(statement):
                connection.execute(statement)
                statement = ""
        if statement.strip():
            raise RuntimeError("Incomplete DAAM migration SQL")

    @property
    def device_id(self) -> str:
        return self._clock.device_id

    def next_hlc(self, connection: sqlite3.Connection) -> str:
        """Allocate a timestamp inside the same write transaction as its sync record."""
        if not connection.in_transaction:
            raise RuntimeError("An open DAAM write transaction is required")
        stamp = self._clock.next(self._read_state(connection, "last_hlc"))
        self._write_state(connection, "last_hlc", stamp)
        return stamp

    @staticmethod
    def _read_state(connection: sqlite3.Connection, key: str):
        row = connection.execute(
            "SELECT value_json FROM app_state WHERE key = ?", (key,)
        ).fetchone()
        return json.loads(row[0]) if row else None

    @staticmethod
    def _write_state(connection: sqlite3.Connection, key: str, value: object) -> None:
        connection.execute(
            "INSERT INTO app_state (key, value_json, updated_at) VALUES (?, ?, ?) "
            "ON CONFLICT(key) DO UPDATE SET "
            "value_json = excluded.value_json, updated_at = excluded.updated_at",
            (key, json.dumps(value, allow_nan=False), datetime.now(UTC).isoformat()),
        )

    def get_state(self, key: str):
        with self.read() as connection:
            return self._read_state(connection, key)

    def set_state(self, key: str, value: object) -> None:
        with self.write() as connection:
            self._write_state(connection, key, value)

    @contextmanager
    def read(self, *, snapshot: bool = False) -> Iterator[sqlite3.Connection]:
        with self._connection() as connection:
            connection.execute("PRAGMA query_only = ON")
            if snapshot:
                connection.execute("BEGIN")
            yield connection

    @contextmanager
    def write(self) -> Iterator[sqlite3.Connection]:
        with _write_lock, self._connection() as connection, connection:
            connection.execute("BEGIN IMMEDIATE")
            yield connection

    def checkpoint(self) -> None:
        with _write_lock, self._connection() as connection:
            busy, _, _ = connection.execute("PRAGMA wal_checkpoint(TRUNCATE)").fetchone()
            if busy:
                raise RuntimeError("SQLite checkpoint could not finish")
