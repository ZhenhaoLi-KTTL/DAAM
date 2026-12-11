"""Start the local DAAM backend and print the frozen readiness event."""

import json
import os
import socket
import sys
from time import sleep

import uvicorn

from backend.app import create_app
from backend.config import LOOPBACK, PROTOCOL_VERSION, Settings
from backend.core.db import Database

BACKLOG = 128
# Windows can retain an exclusive fixed port while the previous sockets drain.
# The full backoff is 1.5 seconds of the Rust launcher's 10-second ready timeout.
REBIND_DELAYS = (0.05, 0.1, 0.2, 0.4, 0.75)
WSA_BIND_BUSY = (10048, 10013)  # WSAEADDRINUSE, WSAEACCES


def _bind_listener(bound: socket.socket, port: int) -> None:
    if hasattr(socket, "SO_EXCLUSIVEADDRUSE"):
        bound.setsockopt(socket.SOL_SOCKET, socket.SO_EXCLUSIVEADDRUSE, 1)
    for delay in REBIND_DELAYS if port else ():
        try:
            bound.bind((LOOPBACK, port))
            return
        except OSError as error:
            if getattr(error, "winerror", None) not in WSA_BIND_BUSY:
                raise
            sleep(delay)
    bound.bind((LOOPBACK, port))


def run(settings: Settings) -> None:
    database = Database(settings.data_dir / "daam.db")

    def request_exit() -> None:
        server.should_exit = True

    with socket.socket(socket.AF_INET, socket.SOCK_STREAM) as bound:
        _bind_listener(bound, settings.port)
        database.initialize()
        config = uvicorn.Config(
            create_app(settings, database, request_exit),
            backlog=BACKLOG,
            proxy_headers=False,
            access_log=False,
            log_level="warning",
            ws="websockets-sansio",
            ws_max_size=64 * 1024,
            lifespan="on",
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
