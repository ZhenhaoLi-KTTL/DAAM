"""Decode provider streams without passing upstream diagnostics through to clients."""

import json
from dataclasses import dataclass

import httpx
from pydantic import SecretStr


class ProviderError(Exception):
    """A public, fixed error code, never a response body or an upstream exception."""


@dataclass
class Usage:
    input_tokens: int | None = None
    output_tokens: int | None = None

    def read(self, raw: dict | None, inputs: str, outputs: str) -> None:
        for field, key in (("input_tokens", inputs), ("output_tokens", outputs)):
            value = (raw or {}).get(key)
            if type(value) is int and 0 <= value <= 2**53:
                setattr(self, field, value)


async def agy_text(events, usage: Usage):
    complete = False
    emitted = False
    async for event in events:
        if event["event"] == "step_update":
            step = event["step_update"]
            if step["step_type"] == "tool":
                raise ProviderError("tool_unavailable")
            if step["step_type"] == "agent_response" and (text := step.get("text_delta")):
                if not isinstance(text, str):
                    raise ProviderError("invalid_response")
                emitted = True
                yield text
        elif event["event"] == "result":
            result = event["result"]
            usage.read(result.get("usage"), "input_tokens", "output_tokens")
            if result.get("status") != "SUCCESS":
                raise ProviderError("primary_failed")
            if not emitted and isinstance(result.get("response"), str) and result["response"]:
                emitted = True
                yield result["response"]
            complete = True
    if not (complete and emitted):
        raise ProviderError("incomplete_response")


async def _sse_data(response):
    parts = []
    async for line in response.aiter_lines():
        if not line and parts:
            yield "\n".join(parts)
            parts.clear()
        elif line.startswith("data:"):
            parts.append(line[5:].lstrip(" "))
    if parts:
        yield "\n".join(parts)


async def openai_text(client, config, key: SecretStr, messages, usage: Usage):
    url = config.openai_compat_base_url.rstrip("/") + "/chat/completions"
    payload = {
        "model": config.openai_compat_model,
        "messages": messages,
        "stream": True,
        "stream_options": {"include_usage": True},
    }
    headers = {"Authorization": "Bearer " + key.get_secret_value()}
    async with client.stream("POST", url, json=payload, headers=headers) as response:
        if not response.is_success:
            raise ProviderError(f"http_{response.status_code}")
        # A misconfigured compatible endpoint can echo its Authorization header,
        # including across SSE events. Only buffer a possible credential prefix.
        secret = key.get_secret_value()
        pending = ""
        async for delta in _openai_content(response, usage):
            text = pending + delta
            if secret in text:
                raise ProviderError("invalid_response")
            length = min(len(text), len(secret) - 1)
            while length and not text.endswith(secret[:length]):
                length -= 1
            boundary = len(text) - length
            pending = text[boundary:]
            if boundary:
                yield text[:boundary]
        if pending:
            yield pending


async def _openai_content(response, usage):
    media_type = response.headers.get("content-type", "").partition(";")[0].strip().lower()
    if media_type != "text/event-stream":
        event = json.loads(await response.aread())
        usage.read(event.get("usage"), "prompt_tokens", "completion_tokens")
        text = event["choices"][0]["message"]["content"]
        if not isinstance(text, str) or not text:
            raise ProviderError("invalid_response")
        yield text
        return

    finished = False
    async for data in _sse_data(response):
        if data.strip() == "[DONE]":
            return
        event = json.loads(data)
        if "error" in event:
            raise ProviderError("fallback_failed")
        usage.read(event.get("usage"), "prompt_tokens", "completion_tokens")
        for choice in event["choices"]:
            if choice.get("index", 0) != 0:
                continue
            finished |= choice.get("finish_reason") is not None
            if text := choice.get("delta", {}).get("content"):
                if not isinstance(text, str):
                    raise ProviderError("invalid_response")
                yield text
    if not finished:
        raise ProviderError("incomplete_response")


def http_client() -> httpx.AsyncClient:
    return httpx.AsyncClient(trust_env=False, follow_redirects=False, timeout=40)
