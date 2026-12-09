"""Verified online backups and local calendar retention."""

from calendar import monthrange
from datetime import UTC, date, datetime, timedelta
from pathlib import Path
from threading import Lock
from typing import Literal
from uuid import uuid4

from backend.core.db import Database
from backend.ops.files import local_directory, managed_path, staged_file

BackupKind = Literal["manual", "daily", "monthly"]
RETENTION = {"daily_days": 14, "monthly_months": 6}


def _months_before(today: date, months: int) -> date:
    year, month_index = divmod(today.year * 12 + today.month - 1 - months, 12)
    month = month_index + 1
    return date(year, month, min(today.day, monthrange(year, month)[1]))


class Backups:
    def __init__(self, database: Database, data_dir: Path):
        self.database = database
        self.data_dir = data_dir
        self._lock = Lock()

    def records(self) -> list[dict]:
        with self.database.read() as connection:
            cursor = connection.execute("SELECT * FROM backup_history ORDER BY created_at DESC, id")
            columns = [item[0] for item in cursor.description]
            records = [dict(zip(columns, values)) for values in cursor]
        for record in records:
            record["quick_check_ok"] = bool(record["quick_check_ok"])
        return records

    def _path(self, directory: Path, record: dict) -> Path:
        recorded = Path(record["file_path"])
        if recorded.parent != directory:
            raise ValueError("Backup record is outside the managed directory")
        return managed_path(directory, recorded.name)

    def latest(self) -> dict | None:
        directory = self.data_dir / "backups"
        if directory.resolve() != directory:
            return None
        for record in self.records():
            try:
                if record["quick_check_ok"] and self._path(directory, record).is_file():
                    return record
            except (OSError, ValueError):
                continue
        return None

    def run(self, kind: BackupKind, *, startup: bool = False) -> dict | None:
        with self._lock:
            directory = local_directory(self.data_dir, "backups")
            now = datetime.now(UTC)
            today = now.astimezone().date()
            records = self.records()
            if startup and self._verified_daily(directory, records, today):
                self._prune(directory, records, today)
                return None

            backup_id = uuid4().hex
            path = managed_path(directory, f"daam-{kind}-{today}-{backup_id}.db")
            with staged_file(path) as staging:
                version = self.database.hot_backup(staging)
                size = staging.stat().st_size
            record = {
                "id": backup_id,
                "backup_kind": kind,
                "file_path": str(path),
                "size_bytes": size,
                "quick_check_ok": True,
                "db_user_version": version,
                "created_at": now.isoformat(),
            }
            try:
                with self.database.write() as connection:
                    connection.execute(
                        "INSERT INTO backup_history (id, backup_kind, file_path, size_bytes, "
                        "quick_check_ok, db_user_version, created_at) VALUES (?, ?, ?, ?, ?, ?, ?)",
                        tuple(record.values()),
                    )
            except Exception:
                path.unlink(missing_ok=True)
                raise
            self._prune(directory, records, today)
            return record

    def _verified_daily(self, directory: Path, records: list[dict], today: date) -> bool:
        for record in records:
            if record["backup_kind"] != "daily" or not record["quick_check_ok"]:
                continue
            if datetime.fromisoformat(record["created_at"]).astimezone().date() != today:
                continue
            try:
                version = self.database.check_backup(self._path(directory, record))
                if version == record["db_user_version"]:
                    return True
            except (OSError, RuntimeError, ValueError):
                pass
            with self.database.write() as connection:
                connection.execute(
                    "UPDATE backup_history SET quick_check_ok = 0 WHERE id = ?", (record["id"],)
                )
        return False

    def _prune(self, directory: Path, records: list[dict], today: date) -> None:
        cutoff = {
            "daily": today - timedelta(days=RETENTION["daily_days"]),
            "monthly": _months_before(today, RETENTION["monthly_months"]),
        }
        removed = []
        for record in records:
            boundary = cutoff.get(record["backup_kind"])
            if boundary is None:
                continue
            try:
                if datetime.fromisoformat(record["created_at"]).astimezone().date() >= boundary:
                    continue
                self._path(directory, record).unlink(missing_ok=True)
            except (OSError, ValueError):
                # Keep the record when deletion fails so the next backup can retry.
                continue
            removed.append((record["id"],))
        if removed:
            with self.database.write() as connection:
                connection.executemany("DELETE FROM backup_history WHERE id = ?", removed)
