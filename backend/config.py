"""Configuration shared by the M0 launcher and its local interfaces."""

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
        return cls(directory, token, port, origins, llm_mode, env.get("DAAM_SAFE_MODE") == "1")
