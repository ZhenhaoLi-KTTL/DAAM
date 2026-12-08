"""Expose the Today service through DAAM's authenticated API."""

from datetime import date
from typing import Annotated

from fastapi import APIRouter, Query

from backend.today.models import (
    Day,
    HabitCheckIn,
    RoutineCreate,
    RoutineUpdate,
    TaskCreate,
    TaskUpdate,
    TimeBlockCreate,
    TimeBlockUpdate,
)
from backend.today.service import TodayService, block_event_date
from backend.ws import WindowConnections


def today_router(service: TodayService, windows: WindowConnections) -> APIRouter:
    router = APIRouter(prefix="/api/v1")

    async def notify(
        entity: str,
        action: str,
        row: dict,
        day: str | None = None,
        *,
        feedback: tuple[str, str] | None = None,
    ) -> None:
        await windows.today_event(
            {
                "type": "today.updated",
                "entity": entity,
                "action": action,
                "entity_id": row["id"],
                "date": day,
            },
            feedback=feedback,
        )

    @router.get("/today")
    def overview(date: Annotated[Day | None, Query()] = None):
        return service.overview(day_or_today(date))

    @router.get("/tasks")
    def list_tasks(include_completed: bool = True):
        return {"tasks": service.tasks(include_completed)}

    @router.post("/tasks", status_code=201)
    async def create_task(body: TaskCreate):
        task = service.create_task(body.model_dump())
        await notify("task", "created", task, task["due_date"])
        return task

    @router.patch("/tasks/{task_id}")
    async def update_task(task_id: str, body: TaskUpdate):
        task, day = service.update_task(task_id, body)
        await notify("task", "updated", task, day)
        return task

    @router.delete("/tasks/{task_id}")
    async def delete_task(task_id: str):
        task = service.delete("tasks", task_id)
        await notify("task", "deleted", task, task["due_date"])
        return deleted_marker(task)

    @router.get("/time-blocks")
    def list_blocks(date: Annotated[Day | None, Query()] = None):
        return {"time_blocks": service.blocks(date)}

    @router.post("/time-blocks", status_code=201)
    async def create_block(body: TimeBlockCreate):
        block = service.create_block(body.model_dump())
        await notify("time_block", "created", block, block_event_date(block))
        return block

    @router.patch("/time-blocks/{block_id}")
    async def update_block(block_id: str, body: TimeBlockUpdate):
        block, day = service.update_block(block_id, body)
        await notify("time_block", "updated", block, day)
        return block

    @router.delete("/time-blocks/{block_id}")
    async def delete_block(block_id: str):
        block = service.delete("time_blocks", block_id)
        await notify("time_block", "deleted", block, block_event_date(block))
        return deleted_marker(block)

    @router.get("/routines")
    def list_routines():
        return {"routines": service.routines()}

    @router.post("/routines", status_code=201)
    async def create_routine(body: RoutineCreate):
        routine = service.create_routine(body.model_dump())
        await notify("routine", "created", routine)
        return routine

    @router.patch("/routines/{routine_id}")
    async def update_routine(routine_id: str, body: RoutineUpdate):
        routine = service.update_routine(routine_id, body)
        await notify("routine", "updated", routine)
        return routine

    @router.delete("/routines/{routine_id}")
    async def delete_routine(routine_id: str):
        routine = service.delete("routines", routine_id)
        await notify("routine", "deleted", routine)
        return deleted_marker(routine)

    @router.post("/habits/check-in")
    async def check_in(body: HabitCheckIn):
        summary, category = service.check_in(body)
        await notify(
            "habit_ledger",
            "checked_in",
            summary["entry"],
            body.entry_date,
            feedback=(category, body.entry_type),
        )
        return summary

    @router.delete("/habits/entries/{entry_id}")
    async def undo_entry(entry_id: str):
        entry = service.delete("habit_ledger", entry_id)
        await notify("habit_ledger", "deleted", entry, entry["entry_date"])
        return deleted_marker(entry)

    return router


def day_or_today(value: str | None) -> date:
    return date.fromisoformat(value) if value is not None else date.today()


def deleted_marker(row: dict) -> dict:
    return {"id": row["id"], "deleted_at": row["deleted_at"]}
