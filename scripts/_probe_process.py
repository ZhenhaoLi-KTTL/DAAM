"""Run the Day-1 probes with isolated DAAM state and drained stdio."""

import asyncio
import os
import shutil
import subprocess
from contextlib import asynccontextmanager, contextmanager
from pathlib import Path
from time import monotonic, sleep
from uuid import uuid4

ROOT = Path(__file__).resolve().parents[1]


@contextmanager
def isolated_workspace(*, cleanup_timeout=0):
    scratch = ROOT / ".tmp_run"
    scratch.mkdir(exist_ok=True)
    if scratch.resolve() != scratch:
        raise OSError("probe scratch must be inside the repository")
    workspace = scratch / f"ai-probe-{uuid4().hex}"
    # Inherit the managed workspace ACL on Windows. Explicit 0700 can exclude its worker.
    workspace.mkdir(mode=0o777 if os.name == "nt" else 0o700)
    try:
        yield workspace
    finally:
        deadline = monotonic() + cleanup_timeout
        while True:
            if workspace.resolve() != workspace:
                raise OSError("probe workspace moved outside its original path")
            try:
                shutil.rmtree(workspace)
                break
            except PermissionError as error:
                if getattr(error, "winerror", None) not in (32, 33) or monotonic() >= deadline:
                    raise
                sleep(0.1)


def probe_env(workspace):
    env = os.environ.copy()
    env.update(
        DAAM_DATA_DIR=str(workspace / "data"),
        DAAM_KEYRING_BACKEND="memory",
        DAAM_DEV_PORT="0",
    )
    env.pop("DAAM_AUTH_TOKEN", None)
    return env


def cli_command(name, *arguments):
    executable = shutil.which(name)
    if not executable:
        raise FileNotFoundError(f"{name} was not found on PATH")
    if os.name == "nt" and Path(executable).suffix.lower() in {".cmd", ".bat"}:
        cmd = shutil.which("cmd.exe")
        if not cmd:
            raise FileNotFoundError("cmd.exe was not found on PATH for the CLI shim")
        # CALL handles a quoted shim path without cmd's /C first-quote stripping.
        # This branch accepts only the fixed probe arguments and a safe PATH entry.
        if any(set(arg) & set('"%!^&|<>()\r\n') for arg in (executable, *arguments)):
            raise ValueError(f"{name} batch shim path or argument contains cmd metacharacters")
        return [cmd, "/d", "/v:off", "/c", "call", executable, *arguments]
    return [executable, *arguments]


async def drain(stream):
    while await stream.read(16 * 1024):
        pass


@asynccontextmanager
async def cli_process(command, workspace, env, *, read_stderr=drain):
    process = await asyncio.create_subprocess_exec(
        *command,
        stdin=asyncio.subprocess.PIPE,
        stdout=asyncio.subprocess.PIPE,
        stderr=asyncio.subprocess.PIPE,
        cwd=workspace,
        env=env,
        creationflags=subprocess.CREATE_NO_WINDOW if os.name == "nt" else 0,
        limit=1024 * 1024,
    )
    stderr_task = asyncio.create_task(read_stderr(process.stderr))
    try:
        yield process
    finally:
        process.stdin.close()
        stdout_task = asyncio.create_task(drain(process.stdout))
        try:
            await asyncio.wait_for(process.wait(), timeout=3)
        except TimeoutError:
            try:
                process.kill()
            except ProcessLookupError:
                pass
        try:
            await asyncio.wait_for(asyncio.gather(stdout_task, stderr_task), timeout=3)
        except TimeoutError:
            pass
