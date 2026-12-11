import asyncio
import json
import os
import shutil
from base64 import b64decode, b64encode
from contextlib import contextmanager
from dataclasses import replace
from datetime import UTC, date, datetime, timedelta
from hashlib import sha256
from pathlib import Path
from secrets import token_bytes
from threading import Event
from time import sleep
from zipfile import ZipFile

import pytest
from cryptography.hazmat.primitives.ciphers.aead import AESGCM
from fastapi.testclient import TestClient
from jsonschema import Draft202012Validator
from pydantic import SecretStr

from backend.ai_runtime.adapter import LLMProviderAdapter
from backend.app import create_app
from backend.core.db import SYNC_TABLES, Database
from backend.core.secrets import Secrets, SecretsUnavailable
from backend.ops import backups
from backend.ops.backups import Backups
from backend.tests.test_packs import receive, socket_auth, validate_api
from backend.tests.test_runtime import HOST, HTTP_HEADERS, ROOT, WS_HEADERS

STATUS = "/api/v1/system/status"
KILL = "/api/v1/system/kill-switch"
BACKUPS = "/api/v1/ops/backups"
EXPORT = "/api/v1/ops/snapshot/export"
IMPORT = "/api/v1/ops/snapshot/import"
DIAGNOSTICS = "/api/v1/ops/diagnostics/export"
NOW = "2026-12-08T10:00:00+00:00"
pytestmark = pytest.mark.invariant


@pytest.fixture
def op_client(settings, database):
    repo = settings.data_dir.parent / "repo"
    shutil.copytree(ROOT / "assets/sample-pack", repo / "assets/sample-pack")

    @contextmanager
    def start(**overrides):
        app = create_app(replace(settings, **overrides), database, lambda: None, repo_root=repo)
        with TestClient(app, base_url=f"http://{HOST}", headers=HTTP_HEADERS) as client:
            yield client

    return start, repo


def request_ok(response, schema):
    assert response.status_code == 200, response.text
    body = response.json()
    validate_api(body, schema)
    return body


def test_status_incidents_and_nonblocking_startup(op_client, settings, database, monkeypatch):
    start, repo = op_client
    invalid = repo / "user_data/characters/broken"
    invalid.mkdir(parents=True)
    (invalid / "pack.json").write_text("{}", encoding="utf-8")
    entered, release = Event(), Event()
    real_run = Backups.run

    def blocked_backup(*args, **kwargs):
        if kwargs.get("startup"):
            entered.set()
            assert release.wait(timeout=5)
        return real_run(*args, **kwargs)

    def unavailable(_store):
        raise SecretsUnavailable

    monkeypatch.setattr(Backups, "run", blocked_backup)
    monkeypatch.setattr(Secrets, "get", unavailable)

    with start(safe_mode=True) as client:
        try:
            assert entered.wait(timeout=3)
            response = client.get(STATUS)
            status = request_ok(response, "SystemStatusResponse")
            assert status["db_user_version"] == 1
            assert status["device_id"] == database.device_id
            assert status["active_pack_id"] != "unavailable"
            assert status["active_provider"] == "l0_template"
            assert status["runtime_health"] == "yellow"
            assert status["llm_mode"] == "replay"
            assert status["daily_cap"] == {"light": 20, "planning": 3, "heavy": 0}
            assert status["today_usage"]["light_calls"] == 0
            assert status["today_usage"]["usage_date"] == date.today().isoformat()
            assert status["last_backup"] is None
            assert {issue["code"] for issue in status["issues"]} == {
                "safe_mode",
                "invalid_packs",
                "missing_backup",
                "keyring_unavailable",
            }
            assert all(issue["recovery_action"] for issue in status["issues"])
            assert client.get(STATUS, headers={"X-DAAM-Token": "bad"}).status_code == 401
        finally:
            release.set()

    with start() as client:
        backups = request_ok(client.get(BACKUPS), "BackupListResponse")["backups"]
        assert len(backups) == 1 and backups[0]["backup_kind"] == "daily"
        assert Path(backups[0]["file_path"]).parent == settings.data_dir / "backups"
        assert request_ok(client.get(STATUS), "SystemStatusResponse")["last_backup"] == backups[0]
    backups_service = Backups(database, settings.data_dir)
    assert len(backups_service.records()) == 1
    damaged = Path(backups[0]["file_path"])
    damaged.write_bytes(b"corrupt")
    with start():
        pass
    records = backups_service.records()
    assert len(records) == 2
    assert [record["quick_check_ok"] for record in records] == [True, False]


def test_kill_switch_persists_broadcasts_and_cancels_chat(op_client, database, monkeypatch):
    start, _ = op_client
    cancelled = Event()

    async def blocked_stream(*_args):
        try:
            yield "开始"
            await asyncio.Event().wait()
        finally:
            cancelled.set()

    monkeypatch.setattr(LLMProviderAdapter, "stream", blocked_stream)
    with start() as client, client.websocket_connect("/ws", headers=WS_HEADERS) as socket:
        socket_auth(socket, "workbench")
        assert client.put(KILL, json={"mode": "stop"}).status_code == 422
        assert client.put(KILL, json={"mode": "kill", "extra": 1}).status_code == 422

        response = client.post("/api/v1/chat/turns", json={"message": "一个长对话"})
        assert response.status_code == 202
        turn = response.json()["turn_id"]
        receive(socket, "avatar.state_changed")
        receive(socket, "avatar.state_changed")
        assert receive(socket, "chat.delta")["turn_id"] == turn

        result = request_ok(client.put(KILL, json={"mode": "kill"}), "KillSwitchUpdateResponse")
        assert result["kill_switch_mode"] == "kill" and result["runtime_health"] == "red"
        assert database.get_state("kill_switch_mode") == "kill"
        assert cancelled.is_set()
        done = receive(socket, "chat.done")
        assert done["status"] == "cancelled" and done["turn_id"] == turn
        receive(socket, "avatar.state_changed")
        frame = receive(socket, "system.health_changed")
        assert frame["kill_switch_mode"] == "kill" and frame["status"] == "red"
        socket.send_json({"type": "state.sync_request"})
        snapshot = receive(socket, "state.snapshot")
        assert snapshot["runtime_health"] == "red" and snapshot["active_provider"] == "l0_template"

    with start() as client, client.websocket_connect("/ws", headers=WS_HEADERS) as socket:
        socket_auth(socket, "pet")
        assert client.get(STATUS).json()["kill_switch_mode"] == "kill"
        for mode in ("dnd", "normal"):
            request_ok(client.put(KILL, json={"mode": mode}), "KillSwitchUpdateResponse")
            assert receive(socket, "system.health_changed")["kill_switch_mode"] == mode
            assert client.get(STATUS).json()["kill_switch_mode"] == mode


def test_hot_backup_verification_and_retention(op_client, database, settings, monkeypatch):
    start, _ = op_client
    now = datetime(2026, 8, 31, 12).astimezone(UTC)

    class FrozenDateTime(datetime):
        @classmethod
        def now(cls, tz=None):
            return now.astimezone(tz)

    monkeypatch.setattr(backups, "datetime", FrozenDateTime)
    six_months = datetime(2026, 2, 28, 12).astimezone(UTC)
    stale = six_months - timedelta(days=1)
    directory = settings.data_dir / "backups"
    directory.mkdir()
    dates = {
        "old_daily": ("daily", now - timedelta(days=15)),
        "keep_daily": ("daily", now - timedelta(days=14)),
        "old_monthly": ("monthly", stale),
        "keep_monthly": ("monthly", six_months),
        "keep_manual": ("manual", stale),
    }
    for identity, (kind, created) in dates.items():
        path = directory / f"{identity}.db"
        path.write_bytes(b"old backup fixture")
        with database.write() as conn:
            conn.execute(
                "INSERT INTO backup_history VALUES (?, ?, ?, ?, ?, ?, ?)",
                (identity, kind, str(path), 18, 1, 1, created.isoformat()),
            )
    with start() as client:
        database.set_state("latest_wal_commit", "included in backup")
        result = request_ok(client.post(BACKUPS + "/run"), "BackupRecord")
        assert result["backup_kind"] == "manual" and result["quick_check_ok"]
        backup_path = Path(result["file_path"])
        assert result["size_bytes"] == backup_path.stat().st_size
        assert database.check_backup(backup_path) == 1
        assert Database(backup_path).get_state("latest_wal_commit") == "included in backup"
        listing = request_ok(client.get(BACKUPS), "BackupListResponse")
        assert listing["retention_policy"] == {"daily_days": 14, "monthly_months": 6}
        ids = {record["id"] for record in listing["backups"]}
        for identity in dates:
            keep = identity.startswith("keep")
            assert (identity in ids) == keep
            assert (directory / f"{identity}.db").exists() == keep
        assert client.post(BACKUPS + "/run", json={"kind": "weekly"}).status_code == 422
        request_ok(client.post(BACKUPS + "/run", json={"kind": "monthly"}), "BackupRecord")

        def broken(*_args):
            raise RuntimeError("quick_check failed")

        monkeypatch.setattr(Database, "check_backup", broken)
        before = set(directory.iterdir())
        assert client.post(BACKUPS + "/run").status_code == 500
        assert set(directory.iterdir()) == before


def _seed_sync(database):
    with database.write() as conn:
        stamp = (database.next_hlc(conn), database.device_id)
        conn.execute(
            "INSERT INTO tasks (id,title,notes,created_at,updated_hlc,device_id) "
            "VALUES ('task','task title','private task note',?,?,?)",
            (NOW, *stamp),
        )
        conn.execute(
            "INSERT INTO time_blocks (id,task_id,title,start_at,end_at,updated_hlc,device_id) "
            "VALUES ('block','task','focus',?,?,?,?)",
            (NOW, NOW, *stamp),
        )
        conn.execute(
            "INSERT INTO routines (id,slug,title,category,target_unit,updated_hlc,device_id) "
            "VALUES ('routine','slug','routine','custom','unit',?,?)",
            stamp,
        )
        conn.execute(
            "INSERT INTO habit_ledger (id,routine_id,entry_date,entry_type,note,"
            "recorded_at,updated_hlc,device_id) "
            "VALUES ('habit:routine:2026-12-08','routine','2026-12-08','check_in',"
            "'private habit note',?,?,?)",
            (NOW, *stamp),
        )
        conn.execute(
            "INSERT INTO shared_facts (fact_key,category,content,updated_hlc,device_id) "
            "VALUES ('fact','test','profile',?,?)",
            stamp,
        )
        conn.execute(
            "INSERT INTO character_chat_logs "
            "(id,character_id,role,content,created_at,updated_hlc,device_id) "
            "VALUES ('chat','private-pack','user','private chat content',?,?,?)",
            (NOW, *stamp),
        )


def _export(client, **body):
    response = request_ok(client.post(EXPORT, json=body), "SnapshotExportResponse")
    path = Path(response["path"])
    data = path.read_bytes()
    assert sha256(data).hexdigest() == response["sha256"]
    envelope = json.loads(data)
    contract = json.loads((ROOT / "docs/contracts/snapshot.schema.json").read_bytes())
    Draft202012Validator(contract).validate(envelope)
    return response, path, envelope


@pytest.mark.parametrize("mode", ["master_key", "passphrase"])
def test_encrypted_snapshot_round_trip_dry_run_and_key_scope(op_client, settings, database, mode):
    start, _ = op_client
    passphrase = "a portable passphrase" if mode == "passphrase" else None
    _seed_sync(database)
    database.set_state("local_only", "private app metadata")
    with start() as client:
        report, path, envelope = _export(client, key_mode=mode, passphrase=passphrase)
        assert report["table_counts"] == dict.fromkeys(SYNC_TABLES, 1)
        assert envelope["filename"] == path.name
        assert len(b64decode(envelope["nonce_b64"])) == 12
        assert b"private" not in path.read_bytes()
        _, _, second = _export(client, key_mode=mode, passphrase=passphrase)
        assert envelope["nonce_b64"] != second["nonce_b64"]
        if mode == "passphrase":
            first_kdf, second_kdf = envelope["key_derivation"], second["key_derivation"]
            assert first_kdf["salt_b64"] != second_kdf["salt_b64"]
            assert len(b64decode(first_kdf["salt_b64"])) == 16
        else:
            other = Secrets(replace(settings, data_dir=settings.data_dir.parent / "different"))
            with pytest.raises(ValueError, match="missing"):
                other.snapshot_key()
            assert Secrets(settings).snapshot_key() != other.snapshot_key(create=True)

        with database.write() as conn:
            for table in reversed(SYNC_TABLES):
                conn.execute(f"DELETE FROM {table}")
        database.set_state("local_only", "preserved")
        before_clock = database.get_state("last_hlc")
        if mode == "passphrase":
            # A transported file may be renamed without altering its authenticated envelope.
            moved = settings.data_dir.parent / "迁移快照.json"
            shutil.copyfile(path, moved)
            path = moved
        request = {"input_path": str(path), "passphrase": passphrase}
        preview = request_ok(
            client.post(IMPORT, json={**request, "dry_run": True}), "SnapshotImportResponse"
        )
        assert preview["applied_counts"] == dict.fromkeys(SYNC_TABLES, 1)
        assert preview["total_records"] == 6
        with database.read() as conn:
            for table in SYNC_TABLES:
                assert conn.execute(f"SELECT COUNT(*) FROM {table}").fetchone() == (0,)
        assert database.get_state("last_hlc") == before_clock
        result = request_ok(client.post(IMPORT, json=request), "SnapshotImportResponse")
        assert result == {**preview, "dry_run": False}
        with database.read() as conn:
            assert conn.execute("SELECT fact_key,content FROM shared_facts").fetchall() == [
                ("fact", "profile")
            ]
            assert conn.execute("SELECT task_id FROM time_blocks").fetchone() == ("task",)
            assert conn.execute("SELECT COUNT(*) FROM daily_usage").fetchone() == (0,)
        assert database.get_state("local_only") == "preserved"
        assert database.get_state("last_hlc") > before_clock


def _rewrite(path, envelope):
    path.write_text(json.dumps(envelope), encoding="utf-8")


def _seal(path, envelope, key, records):
    aad = "daam:v1:{device_id}|{filename}|{schema_ver}".format_map(envelope).encode()
    plaintext = "".join(json.dumps(record) + "\n" for record in records).encode()
    nonce = token_bytes(12)
    encrypted = AESGCM(key).encrypt(nonce, plaintext, aad)
    _rewrite(
        path,
        {
            **envelope,
            "nonce_b64": b64encode(nonce).decode(),
            "ciphertext_b64": b64encode(encrypted).decode(),
        },
    )


def _task(identity, hlc, device, deleted=None):
    return {
        "table": "tasks",
        "id": identity,
        "updated_hlc": hlc,
        "device_id": device,
        "deleted_at": deleted,
        "row": {"title": f"from {device}", "created_at": NOW},
    }


def test_snapshot_rejects_tamper_wrong_passphrase_future_schema_and_unsafe_paths(
    op_client,
    settings,
    database,
):
    start, _ = op_client
    with start() as client:
        before = database.get_state("last_hlc")
        _, path, envelope = _export(client, key_mode="passphrase", passphrase="right password")
        request = {"input_path": str(path), "passphrase": "right password"}
        assert client.post(IMPORT, json={**request, "passphrase": "wrong"}).status_code == 400
        ciphertext = bytearray(b64decode(envelope["ciphertext_b64"]))
        ciphertext[0] ^= 1
        _rewrite(path, {**envelope, "ciphertext_b64": b64encode(ciphertext).decode()})
        assert client.post(IMPORT, json=request).status_code == 400
        _rewrite(path, {**envelope, "filename": "other.json"})
        assert client.post(IMPORT, json=request).status_code == 400
        _rewrite(path, {"schema_ver": 2, "ciphertext_b64": "invalid"})
        refused = client.post(IMPORT, json={**request, "dry_run": True})
        assert refused.status_code == 409
        assert refused.json() == dict.fromkeys(("code", "detail"), "schema_version_too_new")
        assert database.get_state("last_hlc") == before
        for target in ("../escape.json", "NUL.txt", str(settings.data_dir / "daemon.json")):
            assert client.post(EXPORT, json={"output_path": target}).status_code == 400
        assert client.post(EXPORT, json={"output_path": str(path)}).status_code == 400
        assert client.post(IMPORT, json={"input_path": "../escape.json"}).status_code == 400
        assert client.post(EXPORT, json={"passphrase": "short"}).status_code == 422


def test_snapshot_import_accepts_absolute_and_managed_paths(op_client, settings):
    start, _ = op_client
    with start() as client:
        _, path, _ = _export(client)
        external = shutil.copy2(path, settings.data_dir.parent / path.name)
        external = Path(external)
        path_with_slashes = external.drive.lower() + external.as_posix()[len(external.drive) :]
        for candidate in (path.name, path_with_slashes):
            request_ok(
                client.post(IMPORT, json={"input_path": candidate, "dry_run": True}),
                "SnapshotImportResponse",
            )


def test_snapshot_import_rejects_redirected_parent(op_client, settings):
    start, _ = op_client
    with start() as client:
        _, path, _ = _export(client)
        alias = settings.data_dir.parent / "linked"
        if os.name == "nt":
            from _winapi import CreateJunction

            # CreateJunction makes the directory before opening it exclusively.
            # A sharing violation can leave the empty directory behind.
            for attempt in range(3):
                alias = alias.with_name(f"linked-{attempt}")
                try:
                    CreateJunction(str(path.parent), str(alias))
                except OSError as error:
                    if getattr(error, "winerror", None) != 32 or attempt == 2:
                        raise
                    sleep(0.05)
                else:
                    assert alias.is_junction()
                    break
        else:
            alias.symlink_to(path.parent, target_is_directory=True)
        try:
            assert (alias / path.name).is_file()
            response = client.post(IMPORT, json={"input_path": str(alias / path.name)})
            assert response.status_code == 400
        finally:
            alias.rmdir() if alias.is_junction() else alias.unlink()


def test_snapshot_lww_tombstones_hlc_and_atomic_merge(op_client, database, settings):
    start, _ = op_client
    with start() as client:
        _, path, envelope = _export(client)
        key = Secrets(settings).snapshot_key()
        base = "2000000000000-0010-remote"
        stamp = "2000000000001-0000-remote"
        request = {"input_path": path.name}
        _seal(path, envelope, key, [_task("same", base, "aaa"), _task("gone", stamp, "zzz", NOW)])
        assert (
            request_ok(client.post(IMPORT, json=request), "SnapshotImportResponse")[
                "applied_counts"
            ]["tasks"]
            == 2
        )
        _seal(path, envelope, key, [_task("same", base, "zzz"), _task("gone", base, "zzz")])
        result = request_ok(client.post(IMPORT, json=request), "SnapshotImportResponse")
        assert result["applied_counts"]["tasks"] == result["skipped_older_counts"]["tasks"] == 1
        with database.read() as conn:
            assert conn.execute("SELECT title,deleted_at FROM tasks ORDER BY id").fetchall() == [
                ("from zzz", NOW),
                ("from zzz", None),
            ]
        assert database.get_state("last_hlc") > stamp
        reopened = Database(database.path)
        reopened.initialize()
        with reopened.write() as conn:
            assert reopened.next_hlc(conn) > stamp

        impossible_block = {
            "table": "time_blocks",
            "id": "block",
            "updated_hlc": stamp,
            "device_id": "remote",
            "deleted_at": None,
            "row": {"task_id": "unknown", "title": "orphan", "start_at": NOW, "end_at": NOW},
        }
        _seal(path, envelope, key, [_task("new", stamp, "remote"), impossible_block])
        before = database.get_state("last_hlc")
        for dry_run in (False, True):
            assert client.post(IMPORT, json={**request, "dry_run": dry_run}).status_code == 400
            assert database.get_state("last_hlc") == before
            with database.read() as conn:
                assert conn.execute("SELECT COUNT(*) FROM tasks").fetchone() == (2,)
        for table in ("app_state", "daily_usage", "backup_history", "goals"):
            _seal(path, envelope, key, [{**_task("not-allowed", stamp, "remote"), "table": table}])
            assert client.post(IMPORT, json=request).status_code == 400


def test_diagnostics_combines_allowlisted_metadata_and_redacts_all_content(
    op_client,
    settings,
    database,
):
    start, _ = op_client
    _seed_sync(database)
    key = "api-key-in-test"
    Secrets(settings).set(SecretStr(key))
    scoped_token = "mcp-token-in-test"
    passphrase = "snapshot-passphrase-in-test"
    persona = "private character prose"
    run = settings.data_dir / "run"
    run.mkdir()
    (run / "mcp_runtime.json").write_text(json.dumps({"scoped_token": scoped_token}))
    logs = settings.data_dir / "logs"
    logs.mkdir()
    secrets = [
        settings.auth_token,
        key,
        scoped_token,
        passphrase,
        persona,
        "private task note",
        "private habit note",
        "private chat content",
    ]
    with start() as client:
        _, _, _ = _export(client, key_mode="passphrase", passphrase=passphrase)
        (logs / "backend.log").write_text("ERROR: " + " ".join(secrets), encoding="utf-8")
        client.post(BACKUPS + "/run")
        report = request_ok(client.post(DIAGNOSTICS), "DiagnosticsExportResponse")
        path = Path(report["path"])
        assert path.parent == settings.data_dir / "diagnostics"
        assert path.stat().st_size == report["size_bytes"]
        with ZipFile(path) as archive:
            assert (
                archive.namelist()
                == report["included_files"]
                == [
                    "system-status.json",
                    "backend.log",
                    "pack-validation.json",
                    "backup-metadata.json",
                ]
            )
            text = "\n".join(archive.read(name).decode() for name in archive.namelist())
            assert all(value not in text for value in (*secrets, "private-pack", str(path.parent)))
            assert "ERROR [redacted]" in text and "snapshot_exported" in text
            assert json.loads(archive.read("system-status.json"))["last_backup"]["quick_check_ok"]
            assert any(pack["active"] for pack in json.loads(archive.read("pack-validation.json")))
            assert json.loads(archive.read("backup-metadata.json"))
