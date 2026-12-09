"""Exercise ten real Tauri/WebView2 start, tray restart, and quit cycles on Windows."""

import asyncio
import json
import sys
from contextlib import ExitStack

from _probe_process import ROOT, cli_command, cli_process, isolated_workspace, probe_env
from test_m0_lifecycle import observe_worker

GUI_TEST = "runtime::lifecycle::production_windows_tray_and_backend_exit_together"
FORCED_EXIT_TEST = "runtime::tests::windows_job_reclaims_backend_when_owner_drops"


async def relay_stderr(stream):
    while line := await stream.readline():
        print(line.decode("utf-8", errors="replace").rstrip(), file=sys.stderr, flush=True)


async def run_cargo(env, test, evidence):
    command = cli_command(
        "cargo",
        "test",
        "--manifest-path",
        "apps/desktop/src-tauri/Cargo.toml",
        "--locked",
        "--offline",
        "--features",
        "custom-protocol",
        test,
        "--",
        "--ignored",
        "--exact",
        "--nocapture",
    )
    passed = False
    browsers = []
    with ExitStack() as handles:
        async with cli_process(command, ROOT, env, read_stderr=relay_stderr) as process:
            async with asyncio.timeout(180):
                while raw := await process.stdout.readline():
                    line = raw.decode("utf-8", errors="replace").rstrip()
                    if line.startswith("WATCH WEBVIEW2 "):
                        browsers.append(handles.enter_context(observe_worker(int(line.split()[2]))))
                    else:
                        print(line, flush=True)
                        passed |= line.startswith(evidence)
                result = await process.wait()
        if result or not passed:
            raise SystemExit(f"M1 lifecycle verification failed for {evidence}.")
        if test == GUI_TEST:
            assert browsers
            async with asyncio.timeout(8):
                while not all(exited() for exited in browsers):
                    await asyncio.sleep(0.1)
            print(f"PASS all {len(browsers)} WebView2 browser processes exited", flush=True)


async def main():
    if sys.platform != "win32":
        raise SystemExit("M1 lifecycle verification requires Windows Job Objects and WebView2.")
    for cycle in range(1, 11):
        with isolated_workspace(cleanup_timeout=5) as workspace:
            bootstrap = workspace / "bootstrap.json"
            bootstrap.write_text(
                json.dumps(
                    {
                        "schema_version": 1,
                        "repo_root": str(ROOT),
                        "python_exe": ".venv/Scripts/python.exe",
                    }
                ),
                encoding="utf-8",
            )
            env = probe_env(workspace)
            env.update(
                DAAM_BOOTSTRAP_PATH=str(bootstrap),
                DAAM_LLM_MODE="replay",
                DAAM_SAFE_MODE="0" if cycle % 2 == 0 else "1",
                DAAM_DEV_MODE="0",
                DAAM_LIFECYCLE_CYCLE=str(cycle),
            )
            mode = "true" if cycle % 2 == 0 else "false"
            await run_cargo(env, GUI_TEST, f"PASS cycle {cycle}: safe_mode={mode},")
    with isolated_workspace() as workspace:
        env = probe_env(workspace)
        env.update(DAAM_LLM_MODE="replay")
        await run_cargo(env, FORCED_EXIT_TEST, "PASS Job close reclaimed")


if __name__ == "__main__":
    asyncio.run(main())
