"""Select a companion provider, reserve live calls and enforce offline modes."""

import asyncio
import json
import time
from contextlib import aclosing
from dataclasses import asdict, dataclass, field
from pathlib import Path
from random import choice
from typing import Annotated, Literal

import httpx
from pydantic import BaseModel, ConfigDict, Field, SecretStr, field_validator

from backend.ai_runtime import proc, providers
from backend.ai_runtime.providers import ProviderError, Usage
from backend.ai_runtime.quota import DailyQuota, Reservation
from backend.config import Settings
from backend.core.db import Database
from backend.core.secrets import Secrets, SecretsUnavailable
from backend.persona_memory.packs import CharacterPack

Override = Literal["auto", "l0", "live", "fallback"]
REPLAY = Path(__file__).with_name("replay.jsonl")


class AiConfig(BaseModel):
    model_config = ConfigDict(extra="forbid", strict=True, hide_input_in_errors=True)
    fallback_enabled: bool = False
    openai_compat_base_url: Annotated[str, Field(max_length=512)] = ""
    openai_compat_model: Annotated[str, Field(max_length=128)] = ""
    agy_timeout_seconds: Annotated[int, Field(ge=5, le=120)] = 40

    @field_validator("openai_compat_base_url")
    @classmethod
    def valid_url(cls, value: str) -> str:
        if value:
            try:
                url = httpx.URL(value)
            except httpx.InvalidURL:
                raise ValueError("Invalid fallback URL") from None
            if (
                url.scheme not in {"http", "https"}
                or not url.host
                or url.userinfo
                or url.query
                or url.fragment
            ):
                raise ValueError("Expected an HTTP(S) base URL without credentials or query")
        return value


class AiConfigUpdate(AiConfig):
    openai_compat_api_key: Annotated[SecretStr | None, Field(max_length=512, repr=False)] = None


@dataclass
class Reply:
    provider: str
    reason: str | None = None
    usage: Usage = field(default_factory=Usage)
    reservation: Reservation | None = None

    def record_usage(self, connection):
        if self.reservation:
            self.reservation.record_tokens(
                connection, self.usage.input_tokens or 0, self.usage.output_tokens or 0
            )


def prompt_messages(pack: CharacterPack, history: list[dict]) -> list[dict]:
    persona = pack.persona or {}
    system = (
        persona.get("system_prompt") or f"You are the desktop companion {pack.manifest['name']}."
    )
    sections = [f"Character persona\n{system}"]
    for key, heading in (
        ("style_rules", "Style rules"),
        ("safety_boundaries", "Safety boundaries"),
    ):
        if rules := persona.get(key):
            sections.append("\n".join([heading, *(f"- {rule}" for rule in rules)]))
    sections.append("Reply format\nAnswer the user directly in plain text. Do not use tools.")
    messages = [{"role": "system", "content": "\n\n".join(sections)}]
    for example in persona.get("few_shot_examples", []):
        messages.extend({"role": role, "content": example[role]} for role in ("user", "assistant"))
    messages.extend(
        {"role": row["role"], "content": row["content"]} for row in history if row["content"]
    )
    return messages


def local_text(pack: CharacterPack, reason: str | None) -> str:
    key = {"daily_cap_reached": "daily_cap_reached", "kill_switch": "kill_switch_dnd"}.get(
        reason, "offline_fallback"
    )
    if pack.templates:
        return choice(pack.templates[key])
    return pack.manifest.get("l0_templates", {}).get("offline_fallback") or "我在这里。"


async def replay_events():
    for line in REPLAY.read_text(encoding="utf-8").splitlines():
        await asyncio.sleep(0)
        yield json.loads(line)


class LLMProviderAdapter:
    def __init__(self, settings: Settings, database: Database):
        self.settings = settings
        self.database = database
        self.config = AiConfig.model_validate(database.get_state("ai_config") or {})
        self.secrets = Secrets(settings)
        self.quota = DailyQuota(database, settings.daily_cap)
        self.last_provider = self.route("auto").provider

    @property
    def kill_switch(self):
        mode = self.database.get_state("kill_switch_mode")
        return mode if mode in ("kill", "dnd") else "normal"

    @property
    def active_provider(self):
        return self.provider_for_mode(self.kill_switch)

    def provider_for_mode(self, mode: str) -> str:
        if self.settings.safe_mode or mode == "kill":
            return "l0_template"
        return self.last_provider

    def public_config(self):
        try:
            key_configured = bool(self.secrets.get())
        except SecretsUnavailable:
            key_configured = False
        return {
            **self.config.model_dump(),
            "primary_provider": "antigravity",
            "llm_mode": self.settings.llm_mode,
            "openai_compat_api_key_configured": key_configured,
            "daily_cap": asdict(self.settings.daily_cap),
            "today_usage": self.quota.today(),
        }

    def update_config(self, body: AiConfigUpdate):
        changes = body.model_dump(exclude_unset=True, exclude={"openai_compat_api_key"})
        config = self.config.model_copy(update=changes)
        changing_key = "openai_compat_api_key" in body.model_fields_set
        if changing_key:
            previous = self.secrets.get()
            self.secrets.set(body.openai_compat_api_key)
        try:
            self.database.set_state("ai_config", config.model_dump())
        except Exception:
            if changing_key:
                self.secrets.set(previous)
            raise
        self.config = config
        return self.public_config()

    def route(self, override: Override) -> Reply:
        if self.settings.safe_mode:
            return Reply("l0_template", "safe_mode")
        if self.kill_switch == "kill":
            return Reply("l0_template", "kill_switch")
        if override == "l0":
            return Reply("l0_template")
        if self.settings.llm_mode != "live":
            return Reply(self.settings.llm_mode)
        if self.quota.today()["light_calls"] >= self.settings.daily_cap.light:
            return Reply("l0_template", "daily_cap_reached")
        return Reply("openai_compat" if override == "fallback" else "antigravity")

    async def _remote(self, reply, config, messages, *, probe=False):
        # The kill switch can change while the preceding provider is in flight.
        if self.kill_switch == "kill":
            raise ProviderError("kill_switch")
        if reply.provider == "antigravity":
            executable = proc.agy_executable()
            if not executable:
                raise ProviderError("primary_unavailable")
        else:
            if not (probe or config.fallback_enabled):
                raise ProviderError("fallback_disabled")
            if not config.openai_compat_base_url or not config.openai_compat_model:
                raise ProviderError("fallback_unconfigured")
            try:
                key = self.secrets.get()
            except SecretsUnavailable:
                raise ProviderError("keyring_unavailable") from None
            if not key:
                raise ProviderError("fallback_unconfigured")

        reply.reservation = self.quota.reserve(reply.provider)
        if reply.reservation is None:
            raise ProviderError("daily_cap_reached")
        try:
            if reply.provider == "antigravity":
                events = proc.agy_events(
                    executable, messages, self.settings.data_dir / "run", config.agy_timeout_seconds
                )
                async with aclosing(events):
                    async for delta in providers.agy_text(events, reply.usage):
                        yield delta
            else:
                async with providers.http_client() as client, asyncio.timeout(40):
                    stream = providers.openai_text(client, config, key, messages, reply.usage)
                    async with aclosing(stream):
                        async for delta in stream:
                            yield delta
        except TimeoutError:
            raise ProviderError("provider_timeout") from None
        except (
            httpx.HTTPError,
            OSError,
            ValueError,
            KeyError,
            TypeError,
            IndexError,
            AttributeError,
            UnicodeError,
        ):
            raise ProviderError("provider_failed") from None

    async def stream(self, reply, pack, history):
        messages = prompt_messages(pack, history)
        while True:
            self.last_provider = reply.provider
            if reply.provider == "l0_template":
                yield local_text(pack, reply.reason)
                return
            if reply.provider == "mock":
                yield "收到。"
                await asyncio.sleep(0)
                yield "我在听。"
                return
            if reply.provider == "replay":
                async for delta in providers.agy_text(replay_events(), reply.usage):
                    yield delta
                return

            emitted = False
            try:
                async with aclosing(self._remote(reply, self.config, messages)) as stream:
                    async for delta in stream:
                        emitted = True
                        yield delta
                if emitted:
                    return
                raise ProviderError("empty_response")
            except ProviderError as error:
                reply.reason = str(error)
                if emitted:
                    raise
                if reply.reservation:
                    with self.database.write() as connection:
                        reply.record_usage(connection)
                reply.reservation = None
                reply.usage = Usage()
                retry_fallback = (
                    reply.provider == "antigravity"
                    and self.config.fallback_enabled
                    and reply.reason not in ("daily_cap_reached", "kill_switch")
                )
                reply.provider = "openai_compat" if retry_fallback else "l0_template"

    async def test_fallback(self):
        config = self.config
        reply = self.route("fallback")
        started = time.monotonic()
        failure = None
        if reply.provider != "openai_compat":
            failure = reply.reason or "offline_mode"
        else:
            messages = [{"role": "user", "content": "Reply with OK."}]
            try:
                received = False
                remote = self._remote(reply, config, messages, probe=True)
                async with aclosing(remote) as stream:
                    async for delta in stream:
                        received |= bool(delta)
                if not received:
                    failure = "empty_response"
            except ProviderError as error:
                failure = str(error)
            finally:
                if reply.reservation:
                    with self.database.write() as connection:
                        reply.record_usage(connection)
        return {
            "ok": failure is None,
            "error_code": failure,
            "message": "Fallback responded." if failure is None else "Fallback probe unavailable.",
            "latency_ms": round(1000 * (time.monotonic() - started)),
            "model": config.openai_compat_model or None,
        }
