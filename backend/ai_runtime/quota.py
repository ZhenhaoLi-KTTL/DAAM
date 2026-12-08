"""Reserve each live call under the same SQLite writer lock as the daily limit check."""

from dataclasses import dataclass
from datetime import UTC, date, datetime
from typing import Literal

from backend.config import DailyCap
from backend.core.db import Database

Tier = Literal["light", "planning", "heavy"]


@dataclass(frozen=True)
class Reservation:
    day: str
    provider: str
    tier: Tier

    def record_tokens(self, connection, input_tokens: int, output_tokens: int) -> None:
        connection.execute(
            "UPDATE daily_usage SET input_tokens=input_tokens+?, output_tokens=output_tokens+?, "
            "updated_at=? WHERE usage_date=? AND provider=? AND tier=?",
            (
                input_tokens,
                output_tokens,
                datetime.now(UTC).isoformat(),
                self.day,
                self.provider,
                self.tier,
            ),
        )


class DailyQuota:
    def __init__(self, database: Database, cap: DailyCap):
        self.database = database
        self.cap = cap

    def reserve(self, provider: str, tier: Tier = "light") -> Reservation | None:
        with self.database.write() as connection:
            day = date.today().isoformat()
            used = connection.execute(
                "SELECT COALESCE(SUM(call_count),0) FROM daily_usage WHERE usage_date=? AND tier=?",
                (day, tier),
            ).fetchone()[0]
            if used >= getattr(self.cap, tier):
                return None
            connection.execute(
                "INSERT INTO daily_usage (usage_date, provider, tier, call_count, updated_at) "
                "VALUES (?,?,?,1,?) ON CONFLICT(usage_date,provider,tier) DO UPDATE SET "
                "call_count=call_count+1, updated_at=excluded.updated_at",
                (day, provider, tier, datetime.now(UTC).isoformat()),
            )
            return Reservation(day, provider, tier)

    def today(self) -> dict:
        day = date.today().isoformat()
        result = dict(
            usage_date=day,
            light_calls=0,
            planning_calls=0,
            heavy_calls=0,
            input_tokens=0,
            output_tokens=0,
        )
        with self.database.read() as connection:
            for tier, calls, inputs, outputs in connection.execute(
                "SELECT tier,SUM(call_count),SUM(input_tokens),SUM(output_tokens) FROM daily_usage "
                "WHERE usage_date=? GROUP BY tier",
                (day,),
            ):
                result[f"{tier}_calls"] = calls
                result["input_tokens"] += inputs
                result["output_tokens"] += outputs
        return result
