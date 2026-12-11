"""Authenticated system and local operations endpoints."""

import asyncio
from dataclasses import asdict
from shutil import disk_usage
from typing import Annotated, Literal

from fastapi import APIRouter, HTTPException
from fastapi.responses import JSONResponse
from pydantic import BaseModel, ConfigDict, Field, SecretStr

from backend.ai_runtime.chat import ChatService
from backend.config import Settings
from backend.core.db import Database
from backend.core.secrets import SecretsUnavailable
from backend.ops.backups import RETENTION, BackupKind, Backups
from backend.ops.diagnostics import Diagnostics
from backend.ops.snapshot import Snapshots, SnapshotVersionError
from backend.persona_memory.packs import CharacterPack
from backend.ws import KillSwitchMode


class Body(BaseModel):
    model_config = ConfigDict(extra="forbid", strict=True, hide_input_in_errors=True)


class KillSwitchUpdate(Body):
    mode: KillSwitchMode


class BackupRun(Body):
    kind: BackupKind = "manual"


class SnapshotExport(Body):
    key_mode: Literal["master_key", "passphrase"] = "master_key"
    passphrase: Annotated[SecretStr | None, Field(min_length=8, max_length=256, repr=False)] = None
    output_path: Annotated[str | None, Field(min_length=1)] = None


class SnapshotImport(Body):
    input_path: Annotated[str, Field(min_length=1)]
    passphrase: Annotated[SecretStr | None, Field(min_length=1, max_length=256, repr=False)] = None
    dry_run: bool = False


def _issue(code, severity, title, happened, impact, recovery) -> dict:
    return {
        "code": code,
        "severity": severity,
        "title": title,
        "what_happened": happened,
        "impact": impact,
        "recovery_action": recovery,
    }


class Operations:
    def __init__(
        self, settings: Settings, database: Database, chat: ChatService, packs: list[CharacterPack]
    ):
        self.settings = settings
        self.database = database
        self.chat = chat
        self.adapter = chat.adapter
        self.windows = chat.windows
        self.packs = packs
        self.backups = Backups(database, settings.data_dir)
        self.snapshots = Snapshots(database, self.adapter.secrets, settings.data_dir)
        self.diagnostics = Diagnostics(settings.data_dir)
        self._kill_lock = asyncio.Lock()

    def startup_backup(self) -> None:
        self.diagnostics.record("runtime_started")
        try:
            if self.backups.run("daily", startup=True):
                self.diagnostics.record("daily_backup_verified")
        except Exception:
            self.diagnostics.record("daily_backup_failed")

    def _health(self, mode, last_backup):
        issues = []
        if self.settings.safe_mode:
            issues.append(
                _issue(
                    "safe_mode",
                    "yellow",
                    "安全模式已开启",
                    "当前后端以安全模式启动。",
                    "聊天使用本地回复模板。",
                    "确认配置后，从托盘选择「重启后端」恢复常规启动。",
                )
            )
        if mode == "kill":
            issues.append(
                _issue(
                    "kill_switch",
                    "red",
                    "紧急停止已开启",
                    "当前已停止远程模型调用。",
                    "进行中的对话会结束，新对话使用本地模板。",
                    "确认可以恢复后，在工作台将运行模式切回「正常」。",
                )
            )
        elif mode == "dnd":
            issues.append(
                _issue(
                    "do_not_disturb",
                    "info",
                    "勿扰模式已开启",
                    "运行模式已设为勿扰。",
                    "手动打开工作台后仍可继续操作。",
                    "随时可在工作台切回「正常」。",
                )
            )

        invalid_packs = any(pack.manifest is None for pack in self.packs)
        if invalid_packs or self.windows.active_pack is None:
            issues.append(
                _issue(
                    "invalid_packs",
                    "red" if self.windows.active_pack is None else "yellow",
                    "角色包需要检查",
                    "部分角色包校验失败，或者没有可用角色包。",
                    "只有通过校验的角色包可以用于聊天。",
                    "在角色包列表查看错误，修正文件后从托盘重启后端。",
                )
            )
        if last_backup is None:
            issues.append(
                _issue(
                    "missing_backup",
                    "yellow",
                    "没有可用的数据库备份",
                    "未找到已通过校验的备份文件。",
                    "数据库出错时缺少本地恢复点。",
                    "在工作台运行一次手动备份。",
                )
            )
        try:
            self.adapter.secrets.get()
        except SecretsUnavailable:
            issues.append(
                _issue(
                    "keyring_unavailable",
                    "yellow",
                    "系统凭据库不可用",
                    "DAAM 无法读取系统凭据。",
                    "依赖凭据的模型和主密钥快照可能无法使用。",
                    "检查 Windows 凭据管理器，再从托盘重启后端。可改用口令导出快照。",
                )
            )
        severities = {issue["severity"] for issue in issues}
        return (
            "red" if "red" in severities else "yellow" if "yellow" in severities else "green",
            issues,
        )

    def window_health(self) -> tuple[str, str, str]:
        mode = self.adapter.kill_switch
        health, _ = self._health(mode, self.backups.latest())
        return health, mode, self.adapter.provider_for_mode(mode)

    def status(self) -> dict:
        mode = self.adapter.kill_switch
        last_backup = self.backups.latest()
        health, issues = self._health(mode, last_backup)
        return {
            "runtime_health": health,
            "safe_mode": self.settings.safe_mode,
            "kill_switch_mode": mode,
            "llm_mode": self.settings.llm_mode,
            "active_provider": self.adapter.provider_for_mode(mode),
            "active_pack_id": self.windows.active_pack_id,
            "device_id": self.database.device_id,
            "db_user_version": self.database.user_version(),
            "disk_free_bytes": disk_usage(self.settings.data_dir).free,
            "daily_cap": asdict(self.settings.daily_cap),
            "today_usage": self.adapter.quota.today(),
            "last_backup": last_backup,
            "issues": issues,
        }

    def router(self) -> APIRouter:
        router = APIRouter(prefix="/api/v1")

        router.add_api_route("/system/status", self.status, methods=["GET"])

        @router.put("/system/kill-switch")
        async def kill_switch(body: KillSwitchUpdate):
            async with self._kill_lock:
                previous = self.adapter.kill_switch
                updated_at = self.database.set_state("kill_switch_mode", body.mode)
                if previous != "kill" and body.mode == "kill" and (turn := self.chat.active):
                    await self.chat.cancel(turn.id)
                health, _, _ = await asyncio.to_thread(self.window_health)
                self.diagnostics.record("kill_switch_changed")
                await self.windows.broadcast(
                    {
                        "type": "system.health_changed",
                        "status": health,
                        "kill_switch_mode": body.mode,
                        "summary": {
                            "kill": "紧急停止已开启，聊天使用本地模板。",
                            "dnd": "勿扰模式已开启。",
                            "normal": "已切换到正常模式。",
                        }[body.mode],
                    }
                )
                return {
                    "kill_switch_mode": body.mode,
                    "runtime_health": health,
                    "updated_at": updated_at,
                }

        @router.get("/ops/backups")
        def list_backups():
            return {"retention_policy": RETENTION, "backups": self.backups.records()}

        @router.post("/ops/backups/run")
        def run_backup(body: BackupRun | None = None):
            try:
                result = self.backups.run(body.kind if body else "manual")
            except Exception:
                self.diagnostics.record("backup_failed")
                raise HTTPException(500, "Backup could not be verified") from None
            self.diagnostics.record("backup_verified")
            return result

        @router.post("/ops/snapshot/export")
        def export_snapshot(body: SnapshotExport | None = None):
            body = body or SnapshotExport()
            try:
                result = self.snapshots.export(body.key_mode, body.passphrase, body.output_path)
            except (OSError, ValueError, RecursionError):
                raise HTTPException(400, "Snapshot could not be exported") from None
            self.diagnostics.record("snapshot_exported")
            return result

        @router.post("/ops/snapshot/import")
        def import_snapshot(body: SnapshotImport):
            try:
                result = self.snapshots.import_file(body.input_path, body.passphrase, body.dry_run)
            except SnapshotVersionError:
                code = "schema_version_too_new"
                return JSONResponse(status_code=409, content={"detail": code, "code": code})
            except (OSError, ValueError, RecursionError, OverflowError):
                raise HTTPException(400, "Snapshot could not be verified or merged") from None
            if not body.dry_run:
                self.diagnostics.record("snapshot_imported")
            return result

        @router.post("/ops/diagnostics/export")
        def export_diagnostics():
            try:
                return self.diagnostics.export(self.status(), self.packs, self.backups.records())
            except (OSError, ValueError):
                raise HTTPException(500, "Diagnostics could not be exported") from None

        return router
