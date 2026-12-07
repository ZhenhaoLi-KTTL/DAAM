"""One read-only Codex app-server smoke test. Run this file explicitly."""

import asyncio
import itertools
import json
import re
import time
from pathlib import Path

from _probe_process import cli_command, cli_process, isolated_workspace, probe_env

MODEL = "gpt-6.2-sol"
EXPECTED = "DAAM_PROBE_OK"
RPC_TIMEOUT_SECONDS = 20
TURN_TIMEOUT_SECONDS = 45
STOP_STATUS = re.compile(r"\b(?:401|403|429)\b")
WINDOWS = {300: "5h", 10080: "weekly"}


class ProbeError(Exception):
    pass


class CircuitOpen(ProbeError):
    pass


def check_circuit(error):
    serialized = json.dumps(error)
    if match := STOP_STATUS.search(serialized):
        raise CircuitOpen(f"HTTP {match[0]}")
    for reason in ("unauthorized", "usageLimitExceeded", "forbidden"):
        if f'"{reason}"' in serialized:
            raise CircuitOpen(reason)


class RpcClient:
    def __init__(self, process):
        self.process = process
        self.ids = itertools.count(1)

    async def send(self, message):
        self.process.stdin.write(json.dumps(message).encode() + b"\n")
        await self.process.stdin.drain()

    async def read(self):
        line = await self.process.stdout.readline()
        if not line:
            raise ProbeError("app-server closed stdout")
        try:
            message = json.loads(line)
        except (UnicodeError, ValueError) as error:
            raise ProbeError("app-server emitted invalid NDJSON") from error
        if not isinstance(message, dict):
            raise ProbeError("app-server emitted a non-object NDJSON frame")
        if "error" in message:
            check_circuit(message["error"])
        if message.get("method") == "error":
            check_circuit(message["params"]["error"])
        if "method" in message and "id" in message:
            raise ProbeError("app-server requested a client action during the read-only probe")
        return message

    async def request(self, method, params=None):
        request_id = next(self.ids)
        message = {"id": request_id, "method": method}
        if params is not None:
            message["params"] = params
        try:
            async with asyncio.timeout(RPC_TIMEOUT_SECONDS):
                await self.send(message)
                while True:
                    reply = await self.read()
                    if reply.get("id") != request_id:
                        continue
                    if "error" in reply:
                        code = reply["error"].get("code")
                        label = code if isinstance(code, int) else "unknown"
                        raise ProbeError(f"{method} returned JSON-RPC error {label}")
                    return reply["result"]
        except TimeoutError as error:
            raise ProbeError(f"{method} timed out after {RPC_TIMEOUT_SECONDS}s") from error


def check_quota(result):
    bucket = (result.get("rateLimitsByLimitId") or {}).get("codex") or result.get("rateLimits")
    if not isinstance(bucket, dict):
        raise ProbeError("account/rateLimits/read did not return a Codex quota bucket")
    windows = {}
    for key in ("primary", "secondary"):
        window = bucket.get(key) or {}
        duration = window.get("windowDurationMins")
        used = window.get("usedPercent")
        if duration in WINDOWS and type(used) in (int, float) and 0 <= used <= 100:
            windows[duration] = (100 - used, window.get("resetsAt"))
    if not windows:
        raise ProbeError("account/rateLimits/read returned no usable 5h or weekly window")
    for duration, name in WINDOWS.items():
        if duration in windows:
            remaining, reset = windows[duration]
            info = f"{remaining:g}% remaining"
            if type(reset) is int:
                info += f", resets in {max(0, reset - int(time.time()))}s"
            print(f"PASS account/rateLimits/read {name}: {info}")
        else:
            print(f"SKIP account/rateLimits/read {name}: window not returned")
    below_threshold = any(remaining < 15 for remaining, _ in windows.values())
    if bucket.get("rateLimitReachedType") or below_threshold:
        raise CircuitOpen("Codex quota reached or below the DAAM 15% threshold")


async def read_only_turn(rpc, workspace):
    thread = await rpc.request(
        "thread/start",
        {
            "cwd": str(workspace),
            "model": MODEL,
            "approvalPolicy": "never",
            "sandbox": "read-only",
            "ephemeral": True,
        },
    )
    thread_id = thread["thread"]["id"]
    started = time.perf_counter()
    first_text_ms = None
    text = ""
    async with asyncio.timeout(TURN_TIMEOUT_SECONDS):
        turn = await rpc.request(
            "turn/start",
            {
                "threadId": thread_id,
                "effort": "low",
                "input": [
                    {
                        "type": "text",
                        "text": f"Use no tools. Reply with exactly {EXPECTED} and nothing else.",
                    }
                ],
            },
        )
        turn_id = turn["turn"]["id"]
        while True:
            event = await rpc.read()
            params = event.get("params", {})
            method = event.get("method")
            if params.get("threadId") != thread_id:
                continue
            if method == "turn/completed" and params["turn"]["id"] == turn_id:
                completed = params["turn"]
                if completed["status"] != "completed":
                    check_circuit(completed.get("error"))
                    raise ProbeError(f"turn ended with status {completed['status']}")
                break
            if params.get("turnId") != turn_id:
                continue
            if method == "item/agentMessage/delta" and params.get("delta", "").strip():
                if first_text_ms is None:
                    first_text_ms = round((time.perf_counter() - started) * 1000)
            if method in {"item/started", "item/completed"}:
                item = params["item"]
                if item["type"] not in {"userMessage", "agentMessage", "reasoning"}:
                    raise ProbeError(f"unexpected {item['type']} item in the read-only probe")
                if method == "item/completed" and item["type"] == "agentMessage":
                    text = item["text"].strip()
    if text != EXPECTED:
        raise ProbeError("completed turn did not produce the exact expected text")
    latency = f", first text {first_text_ms} ms" if first_text_ms is not None else ""
    print(f"PASS read-only text ({MODEL}): {EXPECTED}{latency}")


async def probe():
    command = cli_command(
        "codex",
        "app-server",
        "-c",
        "cli_auth_credentials_store='file'",
        "-c",
        "mcp_oauth_credentials_store='file'",
        "-c",
        "mcp_servers={}",
        "-c",
        "features.shell_tool=false",
        "-c",
        "web_search='disabled'",
    )
    with isolated_workspace() as temp:
        workspace = Path(temp)
        async with cli_process(command, workspace, probe_env(workspace)) as process:
            rpc = RpcClient(process)
            await rpc.request(
                "initialize",
                {"clientInfo": {"name": "daam_m0_probe", "title": "DAAM", "version": "0.1.0"}},
            )
            await rpc.send({"method": "initialized"})
            print("PASS codex app-server initialize/initialized (stdio JSON-RPC)", flush=True)
            check_quota(await rpc.request("account/rateLimits/read"))
            await read_only_turn(rpc, workspace)


def main():
    try:
        asyncio.run(probe())
    except CircuitOpen as error:
        print(f"FAIL quota/auth circuit opened ({error}). Stopped immediately without polling.")
        return 1
    except TimeoutError:
        print(f"FAIL read-only text turn timed out after {TURN_TIMEOUT_SECONDS}s")
        return 1
    except KeyError:
        print("FAIL app-server reply or event is missing a required protocol field")
        return 1
    except (OSError, ValueError, ProbeError) as error:
        print(f"FAIL {error}")
        return 1
    print("PASS Codex Day-1 probe")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
