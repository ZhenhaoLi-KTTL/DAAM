"""Persist the local schedule and settle habit entries in the SQLite write gateway."""

from datetime import UTC, date, datetime, timedelta
from time import time_ns
from uuid import UUID, uuid4

from fastapi import HTTPException

from backend.core.db import Database
from backend.today.models import HabitCheckIn

DEFAULT_ROUTINES = (
    ("water", "喝水", "杯", 8),
    ("fitness", "健身", "次", 1),
    ("study", "学习", "次", 1),
)

SCHEDULE_TABLES = {"tasks", "time_blocks", "routines", "habit_ledger"}


def new_id() -> str:
    # RFC 9562 UUIDv7 on Python 3.12. Retain uuid4's random bits and variant.
    bits = bytearray(uuid4().bytes)
    bits[:6] = (time_ns() // 1_000_000).to_bytes(6, "big")
    bits[6] = (bits[6] & 0x0F) | 0x70
    return str(UUID(bytes=bytes(bits)))


def now() -> str:
    return datetime.now(UTC).isoformat()


def rows(cursor) -> list[dict]:
    columns = [column[0] for column in cursor.description]
    return [dict(zip(columns, row, strict=True)) for row in cursor]


def public_routine(row: dict) -> dict:
    return {**row, "active": bool(row["active"])}


def local_day(instant: datetime) -> str:
    try:
        return instant.astimezone().date().isoformat()
    except (OSError, OverflowError):
        # The Windows C runtime cannot localize every date representable in UTC.
        return instant.date().isoformat()


def block_dates(block: dict) -> tuple[str, str]:
    start = datetime.fromisoformat(block["start_at"]).astimezone(UTC)
    end = datetime.fromisoformat(block["end_at"]).astimezone(UTC)
    # The end instant is exclusive. A block ending at midnight belongs to the prior day.
    return local_day(start), local_day(end - timedelta(microseconds=1))


def block_event_date(block: dict) -> str | None:
    first, last = block_dates(block)
    return first if first == last else None


class TodayService:
    def __init__(self, database: Database):
        self.database = database
        with database.write() as connection:
            if connection.execute("SELECT 1 FROM routines LIMIT 1").fetchone() is not None:
                return
            for slug, title, unit, target in DEFAULT_ROUTINES:
                self._insert(
                    connection,
                    "routines",
                    f"routine:{slug}",
                    {
                        "slug": slug,
                        "title": title,
                        "category": slug,
                        "target_unit": unit,
                        "daily_target": target,
                    },
                )

    def _sync_fields(self, connection) -> dict:
        return {
            "updated_hlc": self.database.next_hlc(connection),
            "device_id": self.database.device_id,
        }

    def _insert(self, connection, table: str, record_id: str, values: dict) -> dict:
        assert table in SCHEDULE_TABLES
        fields = {"id": record_id, **values, **self._sync_fields(connection)}
        columns = ", ".join(fields)
        placeholders = ", ".join("?" for _ in fields)
        return rows(
            connection.execute(
                f"INSERT INTO {table} ({columns}) VALUES ({placeholders}) RETURNING *",
                tuple(fields.values()),
            )
        )[0]

    def _update(self, connection, table: str, record_id: str, values: dict) -> dict:
        assert table in SCHEDULE_TABLES
        fields = {**values, **self._sync_fields(connection)}
        assignments = ", ".join(f"{column} = ?" for column in fields)
        return rows(
            connection.execute(
                f"UPDATE {table} SET {assignments} WHERE id = ? RETURNING *",
                (*fields.values(), record_id),
            )
        )[0]

    @staticmethod
    def _get(connection, table: str, record_id: str) -> dict:
        assert table in SCHEDULE_TABLES
        result = rows(
            connection.execute(
                f"SELECT * FROM {table} WHERE id = ? AND deleted_at IS NULL", (record_id,)
            )
        )
        if not result:
            raise HTTPException(404, "Record not found")
        return result[0]

    def delete(self, table: str, record_id: str) -> dict:
        with self.database.write() as connection:
            self._get(connection, table, record_id)
            return self._update(connection, table, record_id, {"deleted_at": now()})

    @staticmethod
    def _tasks(connection, include_completed: bool, day: str | None = None) -> list[dict]:
        return rows(
            connection.execute(
                "SELECT * FROM tasks WHERE deleted_at IS NULL "
                "AND (? OR status <> 'done') "
                "AND (? IS NULL OR due_date IS NULL OR due_date = ?) "
                "ORDER BY priority, created_at, id",
                (include_completed, day, day),
            )
        )

    def tasks(self, include_completed: bool) -> list[dict]:
        with self.database.read() as connection:
            return self._tasks(connection, include_completed)

    def create_task(self, values: dict) -> dict:
        with self.database.write() as connection:
            return self._insert(connection, "tasks", new_id(), {**values, "created_at": now()})

    def update_task(self, task_id: str, changes: dict) -> tuple[dict, str | None]:
        with self.database.write() as connection:
            previous = self._get(connection, "tasks", task_id)
            status = changes.get("status", previous["status"])
            if status != previous["status"]:
                changes = {**changes, "completed_at": now() if status == "done" else None}
            updated = self._update(connection, "tasks", task_id, changes)
            day = updated["due_date"] if updated["due_date"] == previous["due_date"] else None
            return updated, day

    @staticmethod
    def _blocks(connection, day: str | None) -> list[dict]:
        blocks = rows(connection.execute("SELECT * FROM time_blocks WHERE deleted_at IS NULL"))
        if day is not None:
            blocks = [
                block for block in blocks if (days := block_dates(block))[0] <= day <= days[1]
            ]
        return sorted(
            blocks, key=lambda block: (datetime.fromisoformat(block["start_at"]), block["id"])
        )

    def blocks(self, day: str | None) -> list[dict]:
        with self.database.read() as connection:
            return self._blocks(connection, day)

    @staticmethod
    def _validate_block(connection, block: dict, changes: dict) -> None:
        if datetime.fromisoformat(block["end_at"]) <= datetime.fromisoformat(block["start_at"]):
            raise HTTPException(422, "end_at must be after start_at")
        if (task_id := changes.get("task_id")) is not None:
            task = connection.execute(
                "SELECT 1 FROM tasks WHERE id = ? AND deleted_at IS NULL", (task_id,)
            ).fetchone()
            if task is None:
                raise HTTPException(422, "Linked task not found")

    def create_block(self, values: dict) -> dict:
        with self.database.write() as connection:
            self._validate_block(connection, values, values)
            return self._insert(connection, "time_blocks", new_id(), values)

    def update_block(self, block_id: str, changes: dict) -> tuple[dict, str | None]:
        with self.database.write() as connection:
            previous = self._get(connection, "time_blocks", block_id)
            self._validate_block(connection, {**previous, **changes}, changes)
            updated = self._update(connection, "time_blocks", block_id, changes)
            day = block_event_date(updated)
            return updated, day if day == block_event_date(previous) else None

    @staticmethod
    def _routines(connection, *, active_only: bool = False) -> list[dict]:
        return [
            public_routine(row)
            for row in rows(
                connection.execute(
                    "SELECT * FROM routines WHERE deleted_at IS NULL "
                    "AND (NOT ? OR active) ORDER BY slug",
                    (active_only,),
                )
            )
        ]

    def routines(self) -> list[dict]:
        with self.database.read() as connection:
            return self._routines(connection)

    def create_routine(self, values: dict) -> dict:
        with self.database.write() as connection:
            if connection.execute(
                "SELECT 1 FROM routines WHERE slug = ?", (values["slug"],)
            ).fetchone():
                raise HTTPException(422, "Routine slug already exists")
            return public_routine(self._insert(connection, "routines", new_id(), values))

    def update_routine(self, routine_id: str, changes: dict) -> dict:
        with self.database.write() as connection:
            self._get(connection, "routines", routine_id)
            return public_routine(self._update(connection, "routines", routine_id, changes))

    @staticmethod
    def _entries(connection, routine_id: str, day: str) -> list[dict]:
        return rows(
            connection.execute(
                "SELECT * FROM habit_ledger "
                "WHERE deleted_at IS NULL AND routine_id = ? AND entry_date = ? "
                "ORDER BY recorded_at, id",
                (routine_id, day),
            )
        )

    @staticmethod
    def _shields_used(connection, routine_id: str, day: date) -> int:
        monday = day - timedelta(days=day.weekday())
        sunday = date.fromordinal(min(monday.toordinal() + 6, date.max.toordinal()))
        return connection.execute(
            "SELECT COUNT(*) FROM habit_ledger WHERE deleted_at IS NULL AND routine_id = ? "
            "AND entry_date BETWEEN ? AND ? AND entry_type = 'grace_shield'",
            (routine_id, monday.isoformat(), sunday.isoformat()),
        ).fetchone()[0]

    @staticmethod
    def _streak(connection, routine: dict, day: date) -> int:
        daily = connection.execute(
            "SELECT entry_date, SUM(CASE WHEN entry_type = 'check_in' THEN value ELSE 0 END), "
            "MAX(entry_type = 'grace_shield') FROM habit_ledger "
            "WHERE deleted_at IS NULL AND routine_id = ? AND entry_date <= ? "
            "GROUP BY entry_date ORDER BY entry_date DESC",
            (routine["id"], day.isoformat()),
        )
        streak = 0
        for entry_date, total, shield in daily:
            if (day - date.fromisoformat(entry_date)).days != streak:
                break
            if total < routine["daily_target"] and not shield:
                break
            streak += 1
        return streak

    def _summary(self, connection, routine: dict, day: date, entries: list[dict]) -> dict:
        used = self._shields_used(connection, routine["id"], day)
        return {
            "today_total": sum(
                entry["value"] for entry in entries if entry["entry_type"] == "check_in"
            ),
            "streak_days": self._streak(connection, routine, day),
            "weekly_shields_used": used,
            "weekly_shields_remaining": max(0, routine["weekly_shields_allowed"] - used),
        }

    def overview(self, day: date) -> dict:
        day_text = day.isoformat()
        with self.database.read(snapshot=True) as connection:
            routines = []
            for routine in self._routines(connection, active_only=True):
                entries = self._entries(connection, routine["id"], day_text)
                summary = self._summary(connection, routine, day, entries)
                routines.append(
                    {
                        **summary,
                        "routine": routine,
                        "completed_today": summary["today_total"] >= routine["daily_target"],
                        "entries": entries,
                    }
                )
            return {
                "date": day_text,
                "tasks": self._tasks(connection, True, day_text),
                "time_blocks": self._blocks(connection, day_text),
                "routines": routines,
            }

    @staticmethod
    def _next_sequence(connection, base_id: str) -> str:
        prefix = f"{base_id}:"
        # The primary-key range includes undo tombstones. Automatic additions never reuse IDs.
        matching = connection.execute(
            "SELECT id FROM habit_ledger WHERE id >= ? AND id < ?", (prefix, f"{base_id};")
        )
        highest = 0
        for (entry_id,) in matching:
            suffix = entry_id[len(prefix) :]
            if suffix.isascii() and suffix.isdecimal() and suffix[0] != "0":
                highest = max(highest, int(suffix))
        return str(highest + 1)

    def check_in(self, request: HabitCheckIn) -> tuple[dict, str]:
        day = date.fromisoformat(request.entry_date)
        with self.database.write() as connection:
            routine = self._get(connection, "routines", request.routine_id)
            entry_id = f"habit:{request.routine_id}:{request.entry_date}"
            if request.entry_type == "check_in" and routine["daily_target"] > 1:
                suffix = request.client_key or self._next_sequence(connection, entry_id)
                entry_id = f"{entry_id}:{suffix}"

            prior = connection.execute(
                "SELECT entry_type, deleted_at FROM habit_ledger WHERE id = ?", (entry_id,)
            ).fetchone()
            if request.entry_type == "grace_shield" and prior != ("grace_shield", None):
                used = self._shields_used(connection, request.routine_id, day)
                if used >= routine["weekly_shields_allowed"]:
                    raise HTTPException(409, "Weekly grace shield budget exhausted")

            values = request.model_dump(exclude={"client_key"})
            values["recorded_at"] = now()
            if prior is None:
                entry = self._insert(connection, "habit_ledger", entry_id, values)
            else:
                entry = self._update(
                    connection, "habit_ledger", entry_id, {**values, "deleted_at": None}
                )
            entries = self._entries(connection, request.routine_id, request.entry_date)
            summary = self._summary(connection, routine, day, entries)
            return {"entry": entry, **summary}, routine["category"]
