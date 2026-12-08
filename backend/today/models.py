"""Request validation for the frozen Today and Habits HTTP contract."""

from datetime import UTC, date, datetime
from typing import Annotated, Literal, TypedDict

from pydantic import AfterValidator, BaseModel, ConfigDict, Field, with_config


def validate_date(value: str) -> str:
    date.fromisoformat(value)
    return value


def normalize_datetime(value: str) -> str:
    try:
        return datetime.fromisoformat(value.replace("z", "Z")).astimezone(UTC).isoformat()
    except OverflowError as error:
        raise ValueError("Date-time is outside the supported UTC range") from error


Day = Annotated[str, Field(pattern=r"^[0-9]{4}-[0-9]{2}-[0-9]{2}$"), AfterValidator(validate_date)]
DateTime = Annotated[
    str,
    Field(
        pattern=r"^[0-9]{4}-[0-9]{2}-[0-9]{2}[Tt][0-9]{2}:[0-9]{2}:[0-9]{2}"
        r"(\.[0-9]+)?([Zz]|[+-](0[0-9]|1[0-9]|2[0-3]):[0-5][0-9])$"
    ),
    AfterValidator(normalize_datetime),
]
Title = Annotated[str, Field(min_length=1, max_length=200)]
Notes = Annotated[str, Field(max_length=4000)]
Priority = Annotated[int, Field(ge=1, le=4)]
EstimatedMinutes = Annotated[int, Field(ge=1, le=1440)]
TaskStatus = Literal["todo", "doing", "done", "cancelled"]
BlockStatus = Literal["planned", "active", "done", "skipped"]
BlockCategory = Literal["work", "study", "fitness", "life"]
RoutineTitle = Annotated[str, Field(min_length=1, max_length=100)]
RoutineUnit = Annotated[str, Field(min_length=1, max_length=24)]
DailyTarget = Annotated[int, Field(ge=1, le=100)]
WeeklyShields = Annotated[int, Field(ge=0, le=7)]
RoutineCategory = Literal["water", "fitness", "study", "custom"]
EntryType = Literal["check_in", "grace_shield", "skip"]

REQUEST_CONFIG = ConfigDict(extra="forbid", strict=True)


class RequestModel(BaseModel):
    model_config = REQUEST_CONFIG


class TaskCreate(RequestModel):
    title: Title
    notes: Notes = ""
    priority: Priority = 2
    due_date: Day | None = None
    estimated_minutes: EstimatedMinutes | None = None


@with_config(REQUEST_CONFIG)
class TaskUpdate(TypedDict, total=False):
    title: Title
    notes: Notes
    status: TaskStatus
    priority: Priority
    due_date: Day | None
    estimated_minutes: EstimatedMinutes | None


class TimeBlockCreate(RequestModel):
    task_id: str | None = None
    title: Title
    start_at: DateTime
    end_at: DateTime
    category: BlockCategory = "work"


@with_config(REQUEST_CONFIG)
class TimeBlockUpdate(TypedDict, total=False):
    task_id: str | None
    title: Title
    start_at: DateTime
    end_at: DateTime
    status: BlockStatus
    category: BlockCategory


class RoutineCreate(RequestModel):
    slug: Annotated[str, Field(pattern=r"^[a-z0-9][a-z0-9_-]{1,63}$")]
    title: RoutineTitle
    category: RoutineCategory
    target_unit: RoutineUnit
    daily_target: DailyTarget = 1
    weekly_shields_allowed: WeeklyShields = 1
    active: bool = True


@with_config(REQUEST_CONFIG)
class RoutineUpdate(TypedDict, total=False):
    title: RoutineTitle
    target_unit: RoutineUnit
    daily_target: DailyTarget
    weekly_shields_allowed: WeeklyShields
    active: bool


class HabitCheckIn(RequestModel):
    routine_id: Annotated[str, Field(min_length=1)]
    entry_date: Day
    entry_type: EntryType
    value: DailyTarget = 1
    note: Annotated[str, Field(max_length=500)] = ""
    client_key: Annotated[str, Field(pattern=r"^[A-Za-z0-9_-]{1,64}$")] | None = None
