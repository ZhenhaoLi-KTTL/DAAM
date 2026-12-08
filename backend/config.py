"""Process configuration shared by the launcher and local runtime."""

import os
import re
from collections.abc import Mapping
from dataclasses import dataclass, field
from pathlib import Path
from typing import Literal

LOOPBACK = "127.0.0.1"
PROTOCOL_VERSION = "m0-v1"
TOKEN_PATTERN = r"^[0-9a-f]{64}$"
LlmMode = Literal["mock", "replay", "live"]


@dataclass(frozen=True, slots=True)
class DailyCap:
    light: int = 20
    planning: int = 3
    heavy: int = 0

    @classmethod
    def parse(cls, value: str) -> "DailyCap":
        limits = {}
        for entry in value.split(","):
            pair = re.fullmatch(r"(light|planning|heavy):([0-9]+)", entry.strip())
            if pair is None or pair[1] in limits:
                raise ValueError("Invalid DAAM_RUNTIME_DAILY_CAP")
            limits[pair[1]] = int(pair[2])
        return cls(**limits)


def read_port(env: Mapping[str, str], name: str, default: int, *, minimum: int = 0) -> int:
    try:
        port = int(env.get(name) or default)
    except ValueError:
        port = -1
    if not minimum <= port <= 65535:
        raise ValueError(f"{name} must be an integer between {minimum} and 65535")
    return port


@dataclass(frozen=True, slots=True)
class Settings:
    data_dir: Path
    auth_token: str = field(repr=False)
    port: int
    origins: tuple[str, ...]
    llm_mode: LlmMode
    safe_mode: bool = False
    daily_cap: DailyCap = DailyCap()
    keyring_backend: Literal["os", "memory"] = "os"

    @classmethod
    def from_env(cls, env: Mapping[str, str] | None = None) -> "Settings":
        if env is None:
            env = os.environ
        token = env.get("DAAM_AUTH_TOKEN", "")
        if not re.fullmatch(TOKEN_PATTERN, token):
            raise ValueError("DAAM_AUTH_TOKEN must contain 64 lowercase hexadecimal characters")

        if data_dir := env.get("DAAM_DATA_DIR"):
            directory = Path(data_dir).expanduser().resolve()
        elif local_app_data := env.get("LOCALAPPDATA"):
            directory = Path(local_app_data).resolve() / "DAAM"
        else:
            raise ValueError("DAAM_DATA_DIR or LOCALAPPDATA is required")

        dev = env.get("DAAM_DEV_MODE") == "1"
        port = read_port(env, "DAAM_DEV_PORT", 18765) if dev else 0
        origins = ("http://tauri.localhost", "https://tauri.localhost")
        if dev:
            vite_port = read_port(env, "DAAM_VITE_PORT", 5173, minimum=1)
            origins += (f"http://{LOOPBACK}:{vite_port}", f"http://localhost:{vite_port}")

        llm_mode = env.get("DAAM_LLM_MODE", "replay" if dev else "mock")
        if llm_mode not in ("mock", "replay", "live"):
            raise ValueError("DAAM_LLM_MODE must be mock, replay or live")
        keyring_backend = env.get("DAAM_KEYRING_BACKEND", "os")
        if keyring_backend not in ("os", "memory"):
            raise ValueError("DAAM_KEYRING_BACKEND must be os or memory")
        cap = DailyCap.parse(env.get("DAAM_RUNTIME_DAILY_CAP", "light:20,planning:3,heavy:0"))
        return cls(
            directory,
            token,
            port,
            origins,
            llm_mode,
            env.get("DAAM_SAFE_MODE") == "1",
            cap,
            keyring_backend,
        )
