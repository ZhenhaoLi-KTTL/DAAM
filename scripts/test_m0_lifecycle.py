"""Run ten real launcher sessions with temporary state and ephemeral loopback ports."""

import asyncio
import ctypes
import json
import secrets
import sys
from contextlib import contextmanager
from ctypes import wintypes
from pathlib import Path
from time import perf_counter

import httpx
from _probe_process import ROOT, cli_command, cli_process, isolated_workspace, probe_env
from jsonschema import Draft202012Validator
from websockets.asyncio.client import connect

CYCLES = 10


@contextmanager
def observe_worker(pid: int):
    """On Windows the venv launcher and the interpreter may have different PIDs."""
    if sys.platform != "win32":
        yield lambda: True
        return

    kernel32 = ctypes.WinDLL("kernel32", use_last_error=True)
    kernel32.OpenProcess.argtypes = (wintypes.DWORD, wintypes.BOOL, wintypes.DWORD)
    kernel32.OpenProcess.restype = wintypes.HANDLE
    kernel32.WaitForSingleObject.argtypes = (wintypes.HANDLE, wintypes.DWORD)
    kernel32.WaitForSingleObject.restype = wintypes.DWORD
    kernel32.CloseHandle.argtypes = (wintypes.HANDLE,)
    kernel32.CloseHandle.restype = wintypes.BOOL
    synchronize = 0x00100000
    wait_object_0 = 0
    handle = kernel32.OpenProcess(synchronize, False, pid)
    if not handle:
        raise ctypes.WinError(ctypes.get_last_error())
    try:
        yield lambda: kernel32.WaitForSingleObject(handle, 0) == wait_object_0
    finally:
        kernel32.CloseHandle(handle)


async def check_session(
    workspace: Path,
    ready_validator: Draft202012Validator,
    *,
    dev: bool,
) -> float:
    token = secrets.token_hex(32)
    env = probe_env(workspace)
    env.update(DAAM_AUTH_TOKEN=token, DAAM_DEV_MODE="1" if dev else "0", DAAM_LLM_MODE="replay")
    env.pop("DAAM_VITE_PORT", None)
    origin = "http://localhost:5173" if dev else "https://tauri.localhost"
    run_dir = Path(env["DAAM_DATA_DIR"]) / "run"
    run_dir.mkdir(parents=True, exist_ok=True)
    runtime_file = run_dir / "mcp_runtime.json"
    runtime_file.write_text("{}", encoding="utf-8")
    command = cli_command(sys.executable, "-m", "backend.launcher")

    async with cli_process(command, ROOT, env) as process:
        line = await asyncio.wait_for(process.stdout.readline(), timeout=10)
        if not line:
            raise RuntimeError("backend exited before publishing the readiness event")
        ready = json.loads(line)
        ready_validator.validate(ready)
        assert token.encode() not in line

        address = f"127.0.0.1:{ready['port']}"
        with observe_worker(ready["pid"]) as worker_exited:
            async with (
                httpx.AsyncClient(base_url=f"http://{address}", trust_env=False) as http,
                connect(f"ws://{address}/ws", proxy=None, origin=origin, open_timeout=2) as ws,
            ):
                headers = {"X-DAAM-Token": token, "Origin": origin}
                assert (await http.get("/health")).status_code == 401
                health = await http.get("/health", headers=headers)
                assert health.status_code == 200
                assert health.headers["access-control-allow-origin"] == origin
                assert health.json()["llm_mode"] == "replay"

                await ws.send(json.dumps({"type": "auth", "token": token, "window": "pet"}))
                assert json.loads(await asyncio.wait_for(ws.recv(), timeout=2))["type"] == "auth_ok"
                await ws.send(json.dumps({"type": "state.sync_request"}))
                snapshot = json.loads(await asyncio.wait_for(ws.recv(), timeout=2))
                assert snapshot["type"] == "state.snapshot"

                start = perf_counter()
                async with asyncio.timeout(2):
                    response = await http.post("/internal/shutdown", headers=headers, json={})
                    assert response.status_code == 202
                    assert response.json() == {"status": "shutting_down"}
                    assert json.loads(await ws.recv())["type"] == "system.shutdown"
                    await ws.wait_closed()
                    assert ws.close_code == 1001
                    assert await process.wait() == 0
                    assert await process.stdout.read() == b""
                    assert worker_exited()
                shutdown_ms = (perf_counter() - start) * 1000

    assert (Path(env["DAAM_DATA_DIR"]) / "daam.db").is_file()
    assert not runtime_file.exists()
    return shutdown_ms


async def main() -> None:
    contract = json.loads((ROOT / "docs/contracts/runtime_ipc.json").read_text(encoding="utf-8"))
    ready_validator = Draft202012Validator(contract["launcher_stdout_ready"]["schema"])
    with isolated_workspace() as workspace:
        for cycle in range(1, CYCLES + 1):
            dev = cycle <= CYCLES // 2
            shutdown_ms = await check_session(workspace, ready_validator, dev=dev)
            mode = "dev" if dev else "prod"
            print(
                f"PASS cycle {cycle}/{CYCLES} ({mode}): shutdown and exit in {shutdown_ms:.0f} ms"
            )


if __name__ == "__main__":
    asyncio.run(main())
