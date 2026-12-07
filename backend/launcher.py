"""Start the local DAAM backend and print the frozen readiness event."""

import json
import os
import socket
import sys
from pathlib import Path

import uvicorn

from backend.app import create_app
from backend.config import LOOPBACK, PROTOCOL_VERSION, Settings
from backend.core.db import Database

SAMPLE_PACK = Path(__file__).resolve().parents[1] / "assets/sample-pack/pack.json"
BACKLOG = 128


def run(settings: Settings) -> None:
    pack_id = json.loads(SAMPLE_PACK.read_text(encoding="utf-8"))["id"]
    if not isinstance(pack_id, str) or not pack_id:
        raise ValueError("sample pack must have an id")
    database = Database(settings.data_dir / "daam.db")

    def request_exit() -> None:
        server.should_exit = True

    with socket.socket(socket.AF_INET, socket.SOCK_STREAM) as bound:
        if hasattr(socket, "SO_EXCLUSIVEADDRUSE"):
            bound.setsockopt(socket.SOL_SOCKET, socket.SO_EXCLUSIVEADDRUSE, 1)
        bound.bind((LOOPBACK, settings.port))
        database.initialize()
        config = uvicorn.Config(
            create_app(settings, pack_id, request_exit),
            backlog=BACKLOG,
            proxy_headers=False,
            access_log=False,
            log_level="warning",
            ws="websockets-sansio",
            ws_max_size=64 * 1024,
            lifespan="off",
            timeout_graceful_shutdown=1,
        )
        config.load()
        server = uvicorn.Server(config)
        # Queue immediate client connects until Uvicorn installs its accept loop.
        bound.listen(BACKLOG)
        print(
            json.dumps(
                {
                    "event": "ready",
                    "host": LOOPBACK,
                    "port": bound.getsockname()[1],
                    "pid": os.getpid(),
                    "protocol_version": PROTOCOL_VERSION,
                }
            ),
            flush=True,
        )
        try:
            server.run(sockets=[bound])
        finally:
            try:
                database.checkpoint()
            finally:
                run_dir = settings.data_dir / "run"
                if run_dir.resolve() == run_dir:
                    (run_dir / "mcp_runtime.json").unlink(missing_ok=True)
        if not server.started:
            raise RuntimeError("Uvicorn failed to start")


def main() -> int:
    try:
        run(Settings.from_env())
    except (KeyError, OSError, RuntimeError, ValueError) as error:
        print(f"DAAM backend failed: {error}", file=sys.stderr)
        return 1
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
