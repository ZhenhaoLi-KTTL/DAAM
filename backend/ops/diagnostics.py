"""Build diagnostics exclusively from allowlisted fields and event labels."""

import json
import re
from collections import deque
from datetime import UTC, datetime
from pathlib import Path
from threading import Lock
from uuid import uuid4
from zipfile import ZIP_DEFLATED, ZipFile

from backend.ops.files import local_directory, managed_path, staged_file
from backend.persona_memory.packs import CharacterPack

LOG_LEVEL = re.compile(rb"^(DEBUG|INFO|WARNING|ERROR|CRITICAL):")
LOG_TAIL_BYTES = 64 * 1024
LOG_EVENTS = {
    "runtime_started",
    "daily_backup_verified",
    "daily_backup_failed",
    "backup_verified",
    "backup_failed",
    "kill_switch_changed",
    "snapshot_exported",
    "snapshot_imported",
    "diagnostics_exported",
}


class Diagnostics:
    def __init__(self, data_dir: Path):
        self.data_dir = data_dir
        self._events: deque[str] = deque(maxlen=120)
        self._lock = Lock()

    def record(self, event: str) -> None:
        if event not in LOG_EVENTS:
            raise ValueError("Unknown diagnostic event")
        with self._lock:
            self._events.append(f"{datetime.now(UTC).isoformat()} {event}")

    def _redacted_log(self) -> str:
        directory = self.data_dir / "logs"
        raw = []
        try:
            if directory.resolve() == directory:
                path = managed_path(directory, "backend.log")
                if path.is_file():
                    with path.open("rb") as log:
                        log.seek(max(0, log.seek(0, 2) - LOG_TAIL_BYTES))
                        for line in log.read(LOG_TAIL_BYTES).splitlines()[-100:]:
                            level = LOG_LEVEL.match(line)
                            label = level[1].decode("ascii") if level else "LOG"
                            raw.append(f"{label} [redacted]")
        except (OSError, ValueError):
            raw.append("raw_log_unavailable")
        with self._lock:
            return "\n".join([*self._events, *raw]) + "\n"

    def export(self, status: dict, packs: list[CharacterPack], backups: list[dict]) -> dict:
        directory = local_directory(self.data_dir, "diagnostics")
        path = managed_path(directory, f"daam-diagnostics-{uuid4().hex}.zip")
        created_at = datetime.now(UTC).isoformat()
        backup_fields = ("backup_kind", "size_bytes", "quick_check_ok", "db_user_version")
        safe_status = {
            key: status[key]
            for key in (
                "runtime_health",
                "kill_switch_mode",
                "safe_mode",
                "llm_mode",
                "active_provider",
                "db_user_version",
                "disk_free_bytes",
                "daily_cap",
                "today_usage",
                "issues",
            )
        }
        safe_status["last_backup"] = (
            {key: status["last_backup"][key] for key in backup_fields}
            if status["last_backup"]
            else None
        )
        pack_reports = [
            {
                "source": pack.source,
                "valid": pack.manifest is not None,
                "active": pack.manifest is not None and pack.id == status["active_pack_id"],
            }
            for pack in packs
        ]
        metadata = [
            {key: record[key] for key in (*backup_fields, "created_at")} for record in backups
        ]
        contents = {
            "system-status.json": json.dumps(safe_status, ensure_ascii=False, indent=2),
            "backend.log": self._redacted_log(),
            "pack-validation.json": json.dumps(pack_reports, indent=2),
            "backup-metadata.json": json.dumps(metadata, indent=2),
        }
        with staged_file(path) as staging:
            with ZipFile(staging, "w", compression=ZIP_DEFLATED) as archive:
                for name, content in contents.items():
                    archive.writestr(name, content)
        self.record("diagnostics_exported")
        return {
            "path": str(path),
            "size_bytes": path.stat().st_size,
            "included_files": list(contents),
            "created_at": created_at,
        }
