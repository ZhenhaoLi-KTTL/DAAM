import json
from concurrent.futures import ThreadPoolExecutor
from datetime import date, datetime
from uuid import UUID

import pytest
import yaml
from fastapi import HTTPException
from jsonschema import Draft202012Validator, FormatChecker

from backend.core.db import Database
from backend.tests.test_packs import PRIVATE_ID, build_client, receive, socket_auth
from backend.tests.test_packs import pack_repo as pack_repo
from backend.tests.test_runtime import HTTP_HEADERS, ROOT, WS_HEADERS
from backend.today.models import HabitCheckIn
from backend.today.service import TodayService

API = "/api/v1"
DAY = "2026-01-05"
WATER = "routine:water"
FITNESS = "routine:fitness"
STUDY = "routine:study"
SCHEMAS = json.loads((ROOT / "docs/contracts/openapi.json").read_text(encoding="utf-8"))[
    "components"
]


@pytest.fixture
def client(settings, database):
    with build_client(settings, database, ROOT) as client:
        client.headers.update(HTTP_HEADERS)
        yield client


def checked(response, schema, status=200):
    assert response.status_code == status, response.text
    body = response.json()
    Draft202012Validator(
        {"$ref": f"#/components/schemas/{schema}", "components": SCHEMAS},
        format_checker=FormatChecker(),
    ).validate(body)
    return body


def record(client, routine_id, day=DAY, entry_type="check_in", **data):
    return client.post(
        f"{API}/habits/check-in",
        json={"routine_id": routine_id, "entry_date": day, "entry_type": entry_type, **data},
    )


def summary(client, routine_id, day=DAY):
    view = checked(client.get(f"{API}/today", params={"date": day}), "TodayOverviewResponse")
    return next(item for item in view["routines"] if item["routine"]["id"] == routine_id)


def assert_tombstone(database, table, before, marker):
    with database.read() as connection:
        updated_hlc, deleted_at, device_id = connection.execute(
            f"SELECT updated_hlc, deleted_at, device_id FROM {table} WHERE id = ?",
            (marker["id"],),
        ).fetchone()
    assert updated_hlc > before["updated_hlc"]
    assert deleted_at == marker["deleted_at"]
    assert device_id == database.device_id
    return updated_hlc


def local_stamp(day, hour):
    return datetime.fromisoformat(f"{day}T{hour}:00:00").astimezone().isoformat()


def test_today_defaults_to_local_date_and_projects_date_scoped_schedule(client):
    today = checked(client.get(f"{API}/today"), "TodayOverviewResponse")
    assert today["date"] == date.today().isoformat()
    assert {(item["routine"]["slug"], item["today_total"]) for item in today["routines"]} == {
        ("water", 0),
        ("fitness", 0),
        ("study", 0),
    }
    for title, due_date in [("Undated", None), ("Today", DAY), ("Other", "2026-01-06")]:
        checked(
            client.post(f"{API}/tasks", json={"title": title, "due_date": due_date}), "Task", 201
        )
    for title, start, end in [
        ("Yesterday to midnight", local_stamp("2026-01-04", "23"), local_stamp(DAY, "00")),
        ("Overnight", local_stamp("2026-01-04", "23"), local_stamp(DAY, "01")),
        ("Morning", local_stamp(DAY, "09"), local_stamp(DAY, "10")),
    ]:
        checked(
            client.post(
                f"{API}/time-blocks", json={"title": title, "start_at": start, "end_at": end}
            ),
            "TimeBlock",
            201,
        )

    checked(client.patch(f"{API}/routines/{STUDY}", json={"active": False}), "Routine")
    view = checked(client.get(f"{API}/today", params={"date": DAY}), "TodayOverviewResponse")
    assert [task["title"] for task in view["tasks"]] == ["Undated", "Today"]
    assert [block["title"] for block in view["time_blocks"]] == ["Overnight", "Morning"]
    assert {item["routine"]["id"] for item in view["routines"]} == {WATER, FITNESS}
    assert (
        len(checked(client.get(f"{API}/time-blocks"), "TimeBlockListResponse")["time_blocks"]) == 3
    )
    filtered = checked(
        client.get(f"{API}/time-blocks", params={"date": DAY}), "TimeBlockListResponse"
    )
    assert filtered["time_blocks"] == view["time_blocks"]


def test_task_completion_switches_and_soft_delete_advances_hlc(client, database):
    task = checked(client.post(f"{API}/tasks", json={"title": "A task"}), "Task", 201)
    assert UUID(task["id"]).version == 7
    assert (task["status"], task["priority"], task["completed_at"]) == ("todo", 2, None)
    url = f"{API}/tasks/{task['id']}"
    done = checked(client.patch(url, json={"status": "done", "due_date": DAY}), "Task")
    assert done["completed_at"] is not None
    assert done["updated_hlc"] > task["updated_hlc"]
    assert checked(client.get(f"{API}/tasks"), "TaskListResponse")["tasks"] == [done]
    assert client.get(f"{API}/tasks?include_completed=false").json() == {"tasks": []}

    still_done = checked(client.patch(url, json={"status": "done", "notes": "Done"}), "Task")
    assert still_done["completed_at"] == done["completed_at"]
    reopened = checked(client.patch(url, json={"status": "doing", "due_date": None}), "Task")
    assert reopened["completed_at"] is None and reopened["due_date"] is None
    assert reopened["updated_hlc"] > still_done["updated_hlc"]
    assert client.get(f"{API}/tasks?include_completed=false").json()["tasks"] == [reopened]
    marker = checked(client.delete(url), "SoftDeleteResponse")
    assert_tombstone(database, "tasks", reopened, marker)
    assert client.get(f"{API}/tasks").json() == {"tasks": []}
    assert client.delete(url).status_code == client.patch(url, json={}).status_code == 404


def test_time_block_validates_effective_interval_and_task_reference(client, database):
    task = checked(client.post(f"{API}/tasks", json={"title": "Linked task"}), "Task", 201)
    original = {
        "title": "Block",
        "task_id": task["id"],
        "start_at": f"{DAY}T10:00:00+02:00",
        "end_at": f"{DAY}T09:00:00Z",
    }
    assert (
        client.post(f"{API}/time-blocks", json={**original, "task_id": "missing"}).status_code
        == 422
    )
    assert (
        client.post(
            f"{API}/time-blocks", json={**original, "end_at": f"{DAY}T08:00:00Z"}
        ).status_code
        == 422
    )
    block = checked(client.post(f"{API}/time-blocks", json=original), "TimeBlock", 201)
    assert (block["status"], block["category"], block["remote_event_id"]) == (
        "planned",
        "work",
        None,
    )
    assert block["start_at"] == f"{DAY}T08:00:00+00:00"
    url = f"{API}/time-blocks/{block['id']}"
    assert client.patch(url, json={"start_at": original["end_at"]}).status_code == 422
    assert client.patch(url, json={"task_id": "missing"}).status_code == 422
    assert client.get(f"{API}/time-blocks").json()["time_blocks"] == [block]
    checked(client.delete(f"{API}/tasks/{task['id']}"), "SoftDeleteResponse")
    assert client.patch(url, json={"task_id": task["id"]}).status_code == 422
    updated = checked(client.patch(url, json={"status": "done", "task_id": None}), "TimeBlock")
    assert updated["updated_hlc"] > block["updated_hlc"]
    assert updated["task_id"] is None and updated["status"] == "done"
    marker = checked(client.delete(url), "SoftDeleteResponse")
    assert_tombstone(database, "time_blocks", updated, marker)
    assert client.get(f"{API}/time-blocks").json() == {"time_blocks": []}
    assert client.delete(url).status_code == 404


def test_routine_crud_and_seeding_does_not_resurrect_deleted_defaults(client, database, settings):
    initial = checked(client.get(f"{API}/routines"), "RoutineListResponse")["routines"]
    assert {row["id"] for row in initial} == {WATER, FITNESS, STUDY}
    create = {"slug": "walk", "title": "Walk", "category": "custom", "target_unit": "walks"}
    routine = checked(client.post(f"{API}/routines", json=create), "Routine", 201)
    assert (routine["daily_target"], routine["weekly_shields_allowed"], routine["active"]) == (
        1,
        1,
        True,
    )
    assert client.post(f"{API}/routines", json=create).status_code == 422
    url = f"{API}/routines/{routine['id']}"
    updated = checked(
        client.patch(url, json={"daily_target": 2, "weekly_shields_allowed": 0, "active": False}),
        "Routine",
    )
    assert updated["updated_hlc"] > routine["updated_hlc"]
    assert (updated["daily_target"], updated["weekly_shields_allowed"], updated["active"]) == (
        2,
        0,
        False,
    )
    assert updated in checked(client.get(f"{API}/routines"), "RoutineListResponse")["routines"]
    for row in [*initial, updated]:
        marker = checked(client.delete(f"{API}/routines/{row['id']}"), "SoftDeleteResponse")
        assert_tombstone(database, "routines", row, marker)
    assert client.patch(url, json={}).status_code == 404
    assert record(client, routine["id"]).status_code == 404

    reopened = Database(database.path)
    reopened.initialize()
    with build_client(settings, reopened, ROOT) as restarted:
        assert restarted.get(f"{API}/routines", headers=HTTP_HEADERS).json() == {"routines": []}
    with reopened.read() as connection:
        assert connection.execute("SELECT COUNT(*) FROM routines").fetchone()[0] == 4


def test_single_count_settles_one_row_and_can_revive_an_undo(client, database):
    first = checked(record(client, FITNESS, client_key="ignored"), "HabitCheckInResponse")
    second = checked(record(client, FITNESS, note="Revised"), "HabitCheckInResponse")
    entry = second["entry"]
    assert first["entry"]["id"] == entry["id"] == f"habit:{FITNESS}:{DAY}"
    assert first["today_total"] == second["today_total"] == 1
    assert entry["note"] == "Revised"
    assert summary(client, FITNESS)["entries"] == [entry]

    undo_url = f"{API}/habits/entries/{entry['id']}"
    marker = checked(client.delete(undo_url), "SoftDeleteResponse")
    tombstone_hlc = assert_tombstone(database, "habit_ledger", entry, marker)
    assert summary(client, FITNESS)["today_total"] == 0
    assert client.delete(undo_url).status_code == 404
    revived = checked(record(client, FITNESS), "HabitCheckInResponse")
    assert revived["entry"]["id"] == entry["id"]
    assert revived["entry"]["deleted_at"] is None
    assert revived["entry"]["updated_hlc"] > tombstone_hlc
    assert revived["today_total"] == revived["streak_days"] == 1


def test_multi_count_client_keys_and_auto_sequence_survive_undo(client):
    checked(client.patch(f"{API}/routines/{WATER}", json={"daily_target": 4}), "Routine")
    prefix = f"habit:{WATER}:{DAY}"
    keyed = checked(record(client, WATER, client_key="glass_1", value=2), "HabitCheckInResponse")
    retried = checked(record(client, WATER, client_key="glass_1", value=2), "HabitCheckInResponse")
    assert keyed["entry"]["id"] == retried["entry"]["id"] == f"{prefix}:glass_1"
    assert retried["today_total"] == 2
    one = checked(record(client, WATER), "HabitCheckInResponse")
    two = checked(record(client, WATER), "HabitCheckInResponse")
    assert [one["entry"]["id"], two["entry"]["id"]] == [f"{prefix}:1", f"{prefix}:2"]
    assert two["today_total"] == 4 and two["streak_days"] == 1
    assert summary(client, WATER)["completed_today"] is True

    checked(client.delete(f"{API}/habits/entries/{prefix}:2"), "SoftDeleteResponse")
    assert summary(client, WATER)["completed_today"] is False
    three = checked(record(client, WATER), "HabitCheckInResponse")
    assert three["entry"]["id"] == f"{prefix}:3"
    assert three["today_total"] == 4 and len(summary(client, WATER)["entries"]) == 3


def test_streak_and_shields_across_iso_week_and_year_boundaries(client):
    first = checked(record(client, FITNESS, "2026-01-02"), "HabitCheckInResponse")
    assert first["streak_days"] == 1
    shield = checked(
        record(client, FITNESS, "2026-01-03", "grace_shield", value=2), "HabitCheckInResponse"
    )
    assert shield["streak_days"] == 2 and shield["today_total"] == 0
    assert summary(client, FITNESS, "2026-01-03")["completed_today"] is False
    assert summary(client, FITNESS, "2025-12-31")["weekly_shields_used"] == 1
    assert shield["weekly_shields_used"] == 1 and shield["weekly_shields_remaining"] == 0
    retry = checked(record(client, FITNESS, "2026-01-03", "grace_shield"), "HabitCheckInResponse")
    assert retry["entry"]["id"] == shield["entry"]["id"]
    assert retry["weekly_shields_used"] == 1
    assert record(client, FITNESS, "2026-01-04", "grace_shield").status_code == 409

    sunday = checked(record(client, FITNESS, "2026-01-04"), "HabitCheckInResponse")
    assert sunday["streak_days"] == 3
    monday = checked(record(client, FITNESS, DAY, "grace_shield"), "HabitCheckInResponse")
    assert monday["streak_days"] == 4 and monday["weekly_shields_used"] == 1
    assert summary(client, FITNESS, "2026-01-06")["streak_days"] == 0

    skip = checked(record(client, FITNESS, "2026-01-03", "skip"), "HabitCheckInResponse")
    assert skip["entry"]["id"] == shield["entry"]["id"]
    assert skip["streak_days"] == skip["weekly_shields_used"] == 0
    assert summary(client, FITNESS)["streak_days"] == 2
    sunday_shield = checked(
        record(client, FITNESS, "2026-01-04", "grace_shield"), "HabitCheckInResponse"
    )
    assert sunday_shield["entry"]["id"] == sunday["entry"]["id"]
    checked(client.delete(f"{API}/habits/entries/{sunday['entry']['id']}"), "SoftDeleteResponse")
    assert summary(client, FITNESS, "2026-01-04")["weekly_shields_remaining"] == 1

    checked(
        client.patch(f"{API}/routines/{FITNESS}", json={"weekly_shields_allowed": 0}), "Routine"
    )
    assert summary(client, FITNESS)["weekly_shields_remaining"] == 0
    assert record(client, FITNESS, "2026-01-06", "grace_shield").status_code == 409


def test_multi_count_shield_and_skip_use_the_unsuffixed_settlement(client):
    partial = checked(record(client, WATER, value=2), "HabitCheckInResponse")
    shield = checked(record(client, WATER, entry_type="grace_shield"), "HabitCheckInResponse")
    assert partial["entry"]["id"] == f"habit:{WATER}:{DAY}:1"
    assert shield["entry"]["id"] == f"habit:{WATER}:{DAY}"
    assert shield["today_total"] == 2
    assert shield["streak_days"] == shield["weekly_shields_used"] == 1

    skip = checked(record(client, WATER, entry_type="skip"), "HabitCheckInResponse")
    assert skip["entry"]["id"] == shield["entry"]["id"]
    assert skip["today_total"] == 2
    assert skip["streak_days"] == skip["weekly_shields_used"] == 0
    assert len(summary(client, WATER)["entries"]) == 2


def test_time_block_handles_dates_outside_the_windows_local_time_range(client):
    block = checked(
        client.post(
            f"{API}/time-blocks",
            json={
                "title": "Early block",
                "start_at": "0001-01-01T00:00:00Z",
                "end_at": "0001-01-01T23:59:00Z",
            },
        ),
        "TimeBlock",
        201,
    )
    filtered = checked(
        client.get(f"{API}/time-blocks", params={"date": "0001-01-01"}), "TimeBlockListResponse"
    )
    assert filtered["time_blocks"] == [block]
    checked(client.delete(f"{API}/time-blocks/{block['id']}"), "SoftDeleteResponse")


def test_concurrent_shields_and_anonymous_check_ins_are_transactional(database):
    service = TodayService(database)

    def add_shield(day):
        try:
            return service.check_in(
                HabitCheckIn(routine_id=FITNESS, entry_date=day, entry_type="grace_shield")
            )[0]["weekly_shields_used"]
        except HTTPException as error:
            return error.status_code

    def add_water(_):
        return service.check_in(
            HabitCheckIn(routine_id=WATER, entry_date=DAY, entry_type="check_in")
        )[0]["entry"]["id"]

    with ThreadPoolExecutor(max_workers=4) as threads:
        assert sorted(threads.map(add_shield, [DAY, "2026-01-06"])) == [1, 409]
        assert set(threads.map(add_water, range(4))) == {
            f"habit:{WATER}:{DAY}:{sequence}" for sequence in range(1, 5)
        }


@pytest.mark.parametrize(
    ("verb", "path", "data"),
    [
        ("GET", "/today?date=2026-02-30", None),
        ("GET", "/time-blocks?date=20260105", None),
        ("POST", "/tasks", {"title": "test", "priority": "2"}),
        ("POST", "/tasks", {"title": "test", "status": "done"}),
        ("PATCH", "/tasks/no-record", {"title": None}),
        ("PATCH", "/time-blocks/no-record", {"start_at": f"{DAY}T10:00:00"}),
        ("PATCH", "/routines/no-record", {"active": 1}),
        ("PATCH", "/routines/no-record", {"slug": "extra"}),
        (
            "POST",
            "/habits/check-in",
            {
                "routine_id": FITNESS,
                "entry_date": DAY,
                "entry_type": "check_in",
                "client_key": "a:b",
            },
        ),
    ],
)
def test_request_validation_matches_contract_error_shape(client, verb, path, data):
    checked(client.request(verb, f"{API}{path}", json=data), "ErrorResponse", 422)


def assert_update(socket, entity, action, entity_id, day=None):
    frame = receive(socket, "today.updated")
    assert (frame["entity"], frame["action"], frame["entity_id"], frame["date"]) == (
        entity,
        action,
        entity_id,
        day,
    )


def test_today_ws_broadcasts_committed_crud_and_uses_local_feedback(client, database):
    with client.websocket_connect("/ws", headers=WS_HEADERS) as socket:
        socket_auth(socket, "workbench")
        task = checked(
            client.post(f"{API}/tasks", json={"title": "WS", "due_date": DAY}), "Task", 201
        )
        assert_update(socket, "task", "created", task["id"], DAY)
        url = f"{API}/tasks/{task['id']}"
        checked(client.patch(url, json={"due_date": "2026-01-06"}), "Task")
        assert_update(socket, "task", "updated", task["id"])
        checked(client.delete(url), "SoftDeleteResponse")
        assert_update(socket, "task", "deleted", task["id"], "2026-01-06")

        block = checked(
            client.post(
                f"{API}/time-blocks",
                json={
                    "title": "WS",
                    "start_at": local_stamp(DAY, "09"),
                    "end_at": local_stamp(DAY, "10"),
                },
            ),
            "TimeBlock",
            201,
        )
        assert_update(socket, "time_block", "created", block["id"], DAY)
        url = f"{API}/time-blocks/{block['id']}"
        checked(client.patch(url, json={"status": "active"}), "TimeBlock")
        assert_update(socket, "time_block", "updated", block["id"], DAY)
        checked(client.delete(url), "SoftDeleteResponse")
        assert_update(socket, "time_block", "deleted", block["id"], DAY)

        routine = checked(
            client.post(
                f"{API}/routines",
                json={
                    "slug": "ws",
                    "title": "WS",
                    "category": "custom",
                    "target_unit": "times",
                },
            ),
            "Routine",
            201,
        )
        assert_update(socket, "routine", "created", routine["id"])
        url = f"{API}/routines/{routine['id']}"
        checked(client.patch(url, json={"title": "Updated"}), "Routine")
        assert_update(socket, "routine", "updated", routine["id"])
        checked(client.delete(url), "SoftDeleteResponse")
        assert_update(socket, "routine", "deleted", routine["id"])

        result = checked(record(client, FITNESS), "HabitCheckInResponse")
        entry = result["entry"]
        assert_update(socket, "habit_ledger", "checked_in", entry["id"], DAY)
        assert receive(socket, "avatar.state_changed")["state"] == "happy"
        assert receive(socket, "bubble.show")["bubble"]["text"] == "打卡已记录。"
        with database.read() as connection:
            assert connection.execute(
                "SELECT updated_hlc FROM habit_ledger WHERE id = ?", (entry["id"],)
            ).fetchone() == (entry["updated_hlc"],)
        checked(client.delete(f"{API}/habits/entries/{entry['id']}"), "SoftDeleteResponse")
        assert_update(socket, "habit_ledger", "deleted", entry["id"], DAY)
        assert summary(client, FITNESS)["entries"] == []


def test_habit_feedback_uses_active_pack_across_windows_without_quota(
    settings, database, pack_repo
):
    path = pack_repo / "user_data/characters" / PRIVATE_ID / "templates.yaml"
    templates = yaml.safe_load(path.read_text(encoding="utf-8"))
    templates["checkin_success"]["water"] = ["Water recorded."]
    path.write_text(yaml.safe_dump(templates), encoding="utf-8")
    with build_client(settings, database, pack_repo) as client:
        client.headers.update(HTTP_HEADERS)
        with (
            client.websocket_connect("/ws", headers=WS_HEADERS) as pet,
            client.websocket_connect("/ws", headers=WS_HEADERS) as bubble,
        ):
            for socket, window in [(pet, "pet"), (bubble, "bubble")]:
                socket_auth(socket, window)
            assert (
                client.post(f"{API}/packs/active", json={"pack_id": PRIVATE_ID}).status_code == 200
            )
            for socket in (pet, bubble):
                receive(socket, "pack.switched")
            last_bubble = None
            for routine_id, entry_type, text, state in [
                (WATER, "check_in", "Water recorded.", "happy"),
                (FITNESS, "check_in", "Recorded.", "happy"),
                (FITNESS, "grace_shield", "Shield.", "happy"),
                (WATER, "skip", "已记录跳过。", "idle"),
            ]:
                result = checked(
                    record(client, routine_id, entry_type=entry_type), "HabitCheckInResponse"
                )
                for socket in (pet, bubble):
                    assert_update(socket, "habit_ledger", "checked_in", result["entry"]["id"], DAY)
                    avatar = receive(socket, "avatar.state_changed")
                    assert (avatar["reason"], avatar["state"]) == ("habits.check_in", state)
                    if last_bubble:
                        assert receive(socket, "bubble.dismiss")["bubble_id"] == last_bubble
                    shown = receive(socket, "bubble.show")["bubble"]
                    assert shown["text"] == text
                last_bubble = shown["bubble_id"]

            assert record(client, FITNESS, "2026-01-06", "grace_shield").status_code == 409
            pet.send_json({"type": "state.sync_request"})
            assert receive(pet, "state.snapshot")["active_bubble"]["bubble_id"] == last_bubble
    with database.read() as connection:
        assert connection.execute("SELECT COUNT(*) FROM daily_usage").fetchone() == (0,)
