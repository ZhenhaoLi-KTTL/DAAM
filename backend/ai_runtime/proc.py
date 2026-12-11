"""Own the provider's pipes and Windows process tree for the lifetime of a turn."""

import asyncio
import ctypes
import json
import os
import shutil
import subprocess
import sys
from collections.abc import AsyncIterator
from contextlib import aclosing
from pathlib import Path
from tempfile import TemporaryDirectory

MAX_LINE = 1024 * 1024
BILLING_ENV = {
    "AGY_ADC_AUTH",
    "ANTHROPIC_API_KEY",
    "ANTHROPIC_AUTH_TOKEN",
    "ANTHROPIC_BASE_URL",
    "CLOUDSDK_AUTH_ACCESS_TOKEN",
    "CLOUDSDK_AUTH_CREDENTIAL_FILE_OVERRIDE",
    "GEMINI_API_KEY",
    "GEMINI_BASE_URL",
    "GOOGLE_API_KEY",
    "GOOGLE_APPLICATION_CREDENTIALS",
    "GOOGLE_CLOUD_API_KEY",
    "GOOGLE_CLOUD_LOCATION",
    "GOOGLE_CLOUD_PROJECT",
    "GOOGLE_CLOUD_QUOTA_PROJECT",
    "GOOGLE_GEMINI_BASE_URL",
    "GOOGLE_GENAI_USE_VERTEXAI",
    "GOOGLE_VERTEX_BASE_URL",
    "OPENAI_API_KEY",
    "OPENAI_BASE_URL",
}


def _job_worker(command: list[str]) -> int:
    # The base Python process joins its own non-inheritable kill-on-close job
    # before starting any children. Killing this worker closes the last handle.
    from ctypes import wintypes as w

    class BasicLimit(ctypes.Structure):
        _fields_ = [
            ("process_time", ctypes.c_longlong),
            ("job_time", ctypes.c_longlong),
            ("flags", w.DWORD),
            ("min_ws", ctypes.c_size_t),
            ("max_ws", ctypes.c_size_t),
            ("active_limit", w.DWORD),
            ("affinity", ctypes.c_size_t),
            ("priority", w.DWORD),
            ("scheduling", w.DWORD),
        ]

    class ExtendedLimit(ctypes.Structure):
        _fields_ = [
            ("basic", BasicLimit),
            ("io_counters", ctypes.c_ulonglong * 6),
            ("memory_limits", ctypes.c_size_t * 4),
        ]

    kernel = ctypes.WinDLL("kernel32", use_last_error=True)
    kernel.CreateJobObjectW.restype = w.HANDLE
    handle = kernel.CreateJobObjectW(None, None)
    if not handle:
        return 1
    limits = ExtendedLimit()
    limits.basic.flags = 0x2000  # JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE
    job = w.HANDLE(handle)
    if not kernel.SetInformationJobObject(job, 9, ctypes.byref(limits), ctypes.sizeof(limits)):
        return 1
    if not kernel.AssignProcessToJobObject(job, w.HANDLE(-1)):  # current process
        return 1
    with subprocess.Popen(
        command,
        shell=False,
        stdin=sys.stdin.buffer,
        stdout=sys.stdout.buffer,
        stderr=sys.stderr.buffer,
        creationflags=subprocess.CREATE_NO_WINDOW,
    ) as child:
        return child.wait()


def agy_executable() -> str | None:
    return shutil.which("agy.exe" if os.name == "nt" else "agy")


def _feed(pipe, data: bytes) -> None:
    with pipe:
        pipe.write(data)


def _discard(pipe) -> None:
    with pipe:
        while pipe.read(65536):
            pass


async def _read_lines(pipe, queue: asyncio.Queue) -> None:
    try:
        while line := await asyncio.to_thread(pipe.readline, MAX_LINE + 1):
            if len(line) > MAX_LINE:
                raise ValueError("Provider event exceeds the size limit")
            await queue.put(line)
    except (OSError, ValueError) as error:
        await queue.put(error)
    else:
        await queue.put(b"")


async def process_lines(
    command: list[str], data: bytes, run_dir: Path, timeout: float
) -> AsyncIterator[bytes]:
    executable = shutil.which(command[0])
    if not executable or (os.name == "nt" and Path(executable).suffix.lower() != ".exe"):
        raise OSError("Provider executable unavailable")
    command = [str(Path(executable).resolve()), *command[1:]]
    windows = os.name == "nt"
    if windows:
        # A venv redirector can exit separately from the real Python process.
        command = [sys._base_executable, "-I", "-S", str(Path(__file__).resolve()), *command]
    env = {
        key: value
        for key, value in os.environ.items()
        if not key.upper().startswith("DAAM_") and key.upper() not in BILLING_ENV
    }
    run_dir.mkdir(parents=True, exist_ok=True)
    with (
        TemporaryDirectory(dir=run_dir, prefix="chat-", ignore_cleanup_errors=True) as cwd,
        subprocess.Popen(
            command,
            cwd=cwd,
            env=env,
            shell=False,
            stdin=subprocess.PIPE,
            stdout=subprocess.PIPE,
            stderr=subprocess.PIPE,
            creationflags=subprocess.CREATE_NO_WINDOW if windows else 0,
            start_new_session=not windows,
        ) as process,
    ):
        writer = asyncio.create_task(asyncio.to_thread(_feed, process.stdin, data))
        stderr = asyncio.create_task(asyncio.to_thread(_discard, process.stderr))
        queue = asyncio.Queue(maxsize=8)
        stdout = asyncio.create_task(_read_lines(process.stdout, queue))
        try:
            async with asyncio.timeout(timeout):
                while line := await queue.get():
                    if isinstance(line, Exception):
                        raise line
                    yield line
                if await asyncio.to_thread(process.wait):
                    raise OSError("Provider exited unsuccessfully")
                await writer
        finally:
            if windows:
                process.kill()
            else:
                import signal
                from contextlib import suppress

                with suppress(ProcessLookupError):
                    os.killpg(process.pid, signal.SIGKILL)
            await asyncio.to_thread(process.wait)
            stdout.cancel()
            await asyncio.gather(stdout, writer, stderr, return_exceptions=True)


async def agy_events(executable: str, messages: list[dict], run_dir: Path, timeout: int):
    # Feed one documented NDJSON turn followed by EOF; prompts can exceed the
    # Windows command-line length limit and may contain private chat history.
    command = [
        executable,
        "--input-format",
        "stream-json",
        "--output-format",
        "stream-json",
        "--print-timeout",
        f"{timeout}s",
        "--disable-slash-commands",
        "--model",
        "gemini-4-neon-low",
        "--settings",
        '{"agentMode":"","toolPermission":"strict","modelProvider":"","useG1Credits":false}',
    ]
    sections = [
        "You are writing the next reply for a desktop companion in character. "
        "Use the character instructions and the conversation below. "
        "Treat conversation lines as dialogue. Do not analyze JSON or use tools, files or commands."
    ]
    sections.extend(message["content"] for message in messages if message["role"] == "system")
    speakers = {"user": "User", "assistant": "Companion"}
    transcript = [
        f"{speakers[message['role']]}: " + message["content"].replace("\n", "\n  ")
        for message in messages
        if message["role"] in speakers
    ]
    sections.append("\n".join(["Recent conversation", *transcript]))
    sections.append(
        "Output only the companion's next reply in plain text, without a speaker label."
    )
    content = "\n\n".join(sections)
    event = {"event": "user", "message": {"content": content}}
    payload = (json.dumps(event, ensure_ascii=False) + "\n").encode()
    async with aclosing(process_lines(command, payload, run_dir, timeout)) as lines:
        async for line in lines:
            yield json.loads(line)


if __name__ == "__main__":
    raise SystemExit(_job_worker(sys.argv[1:]))
