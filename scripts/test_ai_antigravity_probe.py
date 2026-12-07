"""Probe the documented Antigravity CLI without opening its Windows keyring."""

import argparse
import asyncio
import json
import os
import time
from pathlib import Path

from _probe_process import cli_command, cli_process, isolated_workspace, probe_env

EXPECTED = "Lumen: One step at a time."
PROMPT = (
    "You are Lumen, a calm desktop companion. A user feels overwhelmed. "
    "Use no tools. Reply exactly: " + EXPECTED
)
TIMEOUT_SECONDS = 45
HEADLESS_DOC = "https://antigravity.google/docs/cli/headless/"
AUTH_DOC = "https://antigravity.google/docs/install/"
QUOTA_DOC = "https://antigravity.google/docs/cli/commands/usage/"


def report(status, **details):
    print(
        json.dumps(
            {
                "status": status,
                "provider": "antigravity",
                "headless_docs": HEADLESS_DOC,
                "auth_docs": AUTH_DOC,
                "quota": {
                    "status": "BLOCKED",
                    "reason": "Public /usage and /quota are documented as an interactive panel.",
                    "docs": QUOTA_DOC,
                },
                **details,
            },
            indent=2,
        )
    )
    return {"PASS": 0, "NEEDS_DAY2": 1, "BLOCKED": 2}[status]


async def gemini_api_smoke(command, api_key):
    with isolated_workspace() as temp:
        workspace = Path(temp)
        profile = workspace / "profile"
        settings = profile / ".gemini/antigravity-cli/settings.json"
        settings.parent.mkdir(parents=True)
        settings.write_text(
            json.dumps(
                {
                    "modelProvider": "gemini",
                    "agentMode": "",
                    "toolPermission": "strict",
                    "enableTelemetry": False,
                    "useG1Credits": False,
                }
            ),
            encoding="utf-8",
        )
        env = probe_env(workspace)
        env.update(
            USERPROFILE=str(profile),
            APPDATA=str(profile / "AppData/Roaming"),
            LOCALAPPDATA=str(profile / "AppData/Local"),
            AGY_CLI_DISABLE_AUTO_UPDATE="true",
            GEMINI_API_KEY=api_key,
        )
        for variable in ("GOOGLE_GEMINI_BASE_URL", "AGY_ADC_AUTH", "DAAM_AGY_PROBE_GEMINI_API_KEY"):
            env.pop(variable, None)

        started = time.perf_counter()
        first_text_ms = None
        result = None
        async with cli_process(command, workspace, env) as process:
            process.stdin.close()
            async with asyncio.timeout(TIMEOUT_SECONDS):
                async for line in process.stdout:
                    event = json.loads(line)
                    if event["event"] == "step_update":
                        step = event["step_update"]
                        if step["step_type"] == "tool":
                            raise ValueError("agy tried to call a tool")
                        if (
                            step["step_type"] == "agent_response"
                            and first_text_ms is None
                            and step.get("text_delta", "").strip()
                        ):
                            first_text_ms = round((time.perf_counter() - started) * 1000)
                    elif event["event"] == "result":
                        result = event["result"]
                exit_code = await process.wait()
        if exit_code or not result or result.get("status") != "SUCCESS":
            raise ValueError(f"agy did not emit a successful result (exit {exit_code})")
        return result.get("response", "").strip() == EXPECTED, first_text_ms


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument(
        "--gemini-api",
        action="store_true",
        help="opt in to one Gemini API request using DAAM_AGY_PROBE_GEMINI_API_KEY",
    )
    args = parser.parse_args()
    try:
        command = cli_command(
            "agy",
            "-p",
            PROMPT,
            "--output-format",
            "stream-json",
            "--print-timeout",
            "40s",
        )
    except (OSError, ValueError) as error:
        return report("BLOCKED", cli="missing_or_unusable", reason=str(error))
    if not args.gemini_api:
        return report(
            "BLOCKED",
            cli="found",
            channel="google_ai_subscription",
            reason=(
                "Official agy subscription sign-in on Windows uses Credential Manager. "
                "The Day-1 probe forbids the Windows credential backend."
            ),
            persona_match=None,
            first_text_ms=None,
        )

    api_key = os.environ.get("DAAM_AGY_PROBE_GEMINI_API_KEY")
    if not api_key:
        return report("BLOCKED", channel="gemini_api", reason="No probe Gemini API key supplied.")
    try:
        persona_match, first_text_ms = asyncio.run(gemini_api_smoke(command, api_key))
    except (KeyError, OSError, TimeoutError, ValueError):
        return report(
            "NEEDS_DAY2",
            channel="gemini_api",
            headless="FAIL",
            reason="The one-shot CLI streaming request failed or timed out.",
        )
    return report(
        "NEEDS_DAY2",
        channel="gemini_api",
        headless="PASS" if persona_match and first_text_ms is not None else "FAIL",
        persona_match=persona_match,
        first_text_ms=first_text_ms,
        reason="Gemini API billing does not verify the Google AI subscription channel.",
    )


if __name__ == "__main__":
    raise SystemExit(main())
