import asyncio
import json
import shutil
from concurrent.futures import ThreadPoolExecutor
from contextlib import contextmanager
from dataclasses import replace
from threading import Event

import httpx
import pytest
from fastapi.testclient import TestClient
from jsonschema import Draft202012Validator, FormatChecker
from pydantic import ValidationError

from backend.ai_runtime import proc, providers
from backend.ai_runtime.adapter import AiConfigUpdate, prompt_messages
from backend.ai_runtime.quota import DailyQuota
from backend.app import create_app
from backend.config import DailyCap, Settings
from backend.core.secrets import Secrets, SecretsUnavailable
from backend.persona_memory.packs import CharacterPack
from backend.tests.test_packs import receive, socket_auth, validate_api
from backend.tests.test_runtime import HOST, HTTP_HEADERS, ROOT, WS_HEADERS

CHAT = "/api/v1/chat/turns"
MESSAGES = "/api/v1/chat/messages"
CONFIG = "/api/v1/ai/config"
PROBE = "/api/v1/ai/test-fallback"
TEST_KEY = "isolated-test-key"
pytestmark = pytest.mark.invariant


def unexpected(*_args, **_kwargs):
    pytest.fail("Offline test attempted a live provider call")


@pytest.fixture(autouse=True)
def isolated_providers(monkeypatch):
    monkeypatch.setattr(proc, "agy_executable", unexpected)
    monkeypatch.setattr(providers, "http_client", unexpected)


@pytest.fixture
def start_client(settings, database):
    repo = settings.data_dir.parent / "repo"
    shutil.copytree(ROOT / "assets/sample-pack", repo / "assets/sample-pack")

    @contextmanager
    def start(**overrides):
        app = create_app(replace(settings, **overrides), database, lambda: None, repo_root=repo)
        with TestClient(app, base_url=f"http://{HOST}", headers=HTTP_HEADERS) as client:
            yield client

    return start


def start_turn(client, **overrides):
    response = client.post(CHAT, json={"message": "Hello", **overrides})
    assert response.status_code == 202
    accepted = response.json()
    validate_api(accepted, "ChatTurnAccepted")
    return accepted


def terminal(socket, accepted):
    assert receive(socket, "avatar.state_changed")["state"] == "thinking"
    assert receive(socket, "avatar.state_changed")["state"] == "speaking"
    parts = []
    schema = json.loads((ROOT / "docs/contracts/ws_protocol.schema.json").read_text("utf-8"))
    validator = Draft202012Validator(schema, format_checker=FormatChecker())
    while True:
        frame = socket.receive_json()
        validator.validate(frame)
        assert frame["turn_id"] == accepted["turn_id"]
        assert frame["message_id"] == accepted["assistant_message_id"]
        if frame["type"] == "chat.done":
            assert "".join(parts) == frame["full_text"]
            break
        assert frame["type"] == "chat.delta" and frame["seq"] == len(parts)
        parts.append(frame["delta"])
    assert receive(socket, "avatar.state_changed")["state"] == "idle"
    return frame


def configure(client, **changes):
    response = client.put(
        CONFIG,
        json={
            "fallback_enabled": True,
            "openai_compat_model": "local-test",
            "openai_compat_base_url": "https://provider.invalid/v1",
            "openai_compat_api_key": TEST_KEY,
            **changes,
        },
    )
    assert response.status_code == 200
    result = response.json()
    validate_api(result, "AiConfigResponse")
    assert TEST_KEY not in response.text and "openai_compat_api_key" not in result
    return result


@pytest.mark.parametrize("mode", ["mock", "replay"])
def test_zero_quota_modes_stream_and_persist(start_client, database, mode):
    with (
        start_client(llm_mode=mode) as client,
        client.websocket_connect("/ws", headers=WS_HEADERS) as socket,
    ):
        socket_auth(socket, "workbench")
        accepted = start_turn(client, mode_override="live")
        assert accepted["provider"] == mode
        done = terminal(socket, accepted)
        assert (done["status"], done["provider"]) == ("completed", mode)
        history = client.get(MESSAGES).json()
        validate_api(history, "ChatMessagesResponse")
        user, assistant = history["messages"]
        assert user["id"] == accepted["user_message_id"] and user["content"] == "Hello"
        assert assistant["id"] == done["message_id"] and assistant["content"] == done["full_text"]
        assert user["updated_hlc"] < assistant["updated_hlc"] and not history["has_more"]
        socket.send_json({"type": "state.sync_request"})
        assert receive(socket, "state.snapshot")["active_provider"] == mode
        assert client.get("/health").json()["active_provider"] == mode
        probe = client.post(PROBE).json()
        validate_api(probe, "TestFallbackResponse")
        assert probe["error_code"] == "offline_mode"
        assert client.get(CONFIG).json()["today_usage"]["light_calls"] == 0
    with start_client(llm_mode=mode) as client:
        cancel = client.post(f"{CHAT}/{accepted['turn_id']}/cancel")
        validate_api(cancel.json(), "ChatTurnCancelResponse")
        assert cancel.json()["status"] == "already_finished"
        assert client.post(f"{CHAT}/unknown/cancel").status_code == 404


def test_config_key_is_write_only_and_validation_is_sanitized(start_client, database):
    with start_client() as client:
        assert configure(client)["openai_compat_api_key_configured"]
        assert TEST_KEY not in repr(AiConfigUpdate(openai_compat_api_key=TEST_KEY))
        with pytest.raises(ValidationError) as invalid_key:
            AiConfigUpdate(openai_compat_api_key=TEST_KEY * 100)
        assert TEST_KEY not in repr(invalid_key.value)
        saved = database.get_state("ai_config")
        assert "openai_compat_api_key" not in saved and TEST_KEY not in repr(saved)
        assert client.put(CONFIG, json={"agy_timeout_seconds": 12}).json()[
            "openai_compat_api_key_configured"
        ]
        for invalid in (
            {"openai_compat_api_key": TEST_KEY * 100},
            {"openai_compat_base_url": f"https://user:{TEST_KEY}@example.org"},
            {"fallback_enabled": None},
            {"unknown": TEST_KEY},
        ):
            response = client.put(CONFIG, json=invalid)
            assert response.status_code == 422 and TEST_KEY not in response.text
        for empty in (None, ""):
            configure(client)
            assert not client.put(CONFIG, json={"openai_compat_api_key": empty}).json()[
                "openai_compat_api_key_configured"
            ]
        assert TEST_KEY not in client.get(CONFIG).text
    with start_client() as client:
        assert client.get(CONFIG).json()["agy_timeout_seconds"] == 12
        assert client.get(CONFIG).json()["openai_compat_model"] == "local-test"


def test_public_config_survives_keyring_failure(start_client, monkeypatch):
    def unavailable(_):
        raise SecretsUnavailable("Credential store unavailable")

    with start_client(llm_mode="live") as client:
        configure(client)
        monkeypatch.setattr(Secrets, "get", unavailable)
        read = client.get(CONFIG)
        assert read.status_code == 200
        assert read.json()["openai_compat_api_key_configured"] is False
        updated = client.put(CONFIG, json={"agy_timeout_seconds": 12})
        assert updated.status_code == 200 and updated.json()["agy_timeout_seconds"] == 12
        for value in (None, "replacement"):
            assert client.put(CONFIG, json={"openai_compat_api_key": value}).status_code == 503
        assert client.post(PROBE).json()["error_code"] == "keyring_unavailable"


def test_prompt_messages_separates_persona_rules_and_skips_empty_history(tmp_path):
    pack = CharacterPack(
        "sample",
        "sample",
        tmp_path,
        persona={
            "system_prompt": "Speak as the companion.",
            "style_rules": ["Use short sentences.", "Keep a gentle tone."],
            "safety_boundaries": ["Avoid medical advice."],
            "few_shot_examples": [{"user": "Are you there?", "assistant": "I'm here."}],
        },
    )
    system, *dialogue = prompt_messages(
        pack,
        [
            {"role": "user", "content": "Hello."},
            {"role": "assistant", "content": ""},
            {"role": "assistant", "content": "Hi."},
            {"role": "user", "content": "How are you?"},
        ],
    )
    assert system == {
        "role": "system",
        "content": "Character persona\nSpeak as the companion.\n\n"
        "Style rules\n- Use short sentences.\n- Keep a gentle tone.\n\n"
        "Safety boundaries\n- Avoid medical advice.\n\n"
        "Reply format\nAnswer the user directly in plain text. Do not use tools.",
    }
    assert [message["content"] for message in dialogue] == [
        "Are you there?",
        "I'm here.",
        "Hello.",
        "Hi.",
        "How are you?",
    ]


@pytest.mark.parametrize("response_type", ["sse", "json", "401", "403", "429", "truncated"])
def test_primary_failure_fallback_and_usage(start_client, monkeypatch, response_type):
    calls = []

    def respond(request):
        calls.append(request.url)
        assert request.url == "https://provider.invalid/v1/chat/completions"
        assert request.headers["Authorization"] == "Bearer " + TEST_KEY
        payload = json.loads(request.content)
        assert payload["stream"] and payload["messages"][-1]["content"] == "Hello"
        usage = {"prompt_tokens": 13, "completion_tokens": 7}
        if response_type == "json":
            return httpx.Response(
                200, json={"choices": [{"message": {"content": "JSON reply"}}], "usage": usage}
            )
        if response_type.isnumeric():
            return httpx.Response(int(response_type), text=f"sensitive diagnostics {TEST_KEY}")
        frames = [
            {"choices": [{"delta": {"role": "assistant"}}]},
            {"choices": [{"delta": {"content": "SSE "}}]},
        ]
        if response_type == "sse":
            frames.extend(
                [
                    {"choices": [{"delta": {"content": "reply"}, "finish_reason": "stop"}]},
                    {"choices": [], "usage": usage},
                ]
            )
        data = "".join(f"data: {json.dumps(frame)}\n\n" for frame in frames)
        if response_type == "sse":
            data += "data: [DONE]\n\n"
        return httpx.Response(200, headers={"Content-Type": "text/event-stream"}, text=data)

    transport = httpx.MockTransport(respond)
    monkeypatch.setattr(
        providers, "http_client", lambda: httpx.AsyncClient(transport=transport, trust_env=False)
    )
    monkeypatch.setattr(proc, "agy_executable", lambda: None)
    with (
        start_client(llm_mode="live") as client,
        client.websocket_connect("/ws", headers=WS_HEADERS) as socket,
    ):
        socket_auth(socket, "workbench")
        configure(client)
        accepted = start_turn(client)
        done = terminal(socket, accepted)
        assert TEST_KEY not in json.dumps(done) and len(calls) == 1
        usage = client.get(CONFIG).json()["today_usage"]
        assert usage["light_calls"] == 1
        if response_type.isnumeric():
            assert done["provider"] == "l0_template" and done["status"] == "fallback"
            assert done["fallback_reason"] == f"http_{response_type}"
        elif response_type == "truncated":
            assert done["provider"] == "openai_compat" and done["status"] == "error"
            assert done["full_text"] == "SSE " and done["fallback_reason"] == "incomplete_response"
        else:
            assert done["provider"] == "openai_compat" and done["status"] == "fallback"
            assert done["fallback_reason"] == "primary_unavailable"
            assert done["full_text"] == response_type.upper() + " reply"
            assert done["usage"] == {"input_tokens": 13, "output_tokens": 7}
            assert (usage["input_tokens"], usage["output_tokens"]) == (13, 7)
        assert client.get("/health").json()["active_provider"] == done["provider"]
        assert TEST_KEY not in client.get(MESSAGES).text


def test_gate_caps_atomic_reservation_and_offline_templates(settings, database, start_client):
    cap = DailyCap.parse("light:2,planning:1,heavy:0")
    quota = DailyQuota(database, cap)
    with ThreadPoolExecutor(4) as pool:
        reservations = list(pool.map(quota.reserve, ["antigravity", "openai_compat"] * 4))
    assert sum(r is not None for r in reservations) == 2
    assert quota.reserve("antigravity", "heavy") is None
    assert quota.reserve("antigravity", "planning") and not quota.reserve(
        "openai_compat", "planning"
    )
    for safe, kill, expected in (
        (False, "normal", "daily_cap_reached"),
        (True, "normal", "safe_mode"),
        (False, "kill", "kill_switch"),
    ):
        database.set_state("kill_switch_mode", kill)
        with (
            start_client(llm_mode="live", safe_mode=safe, daily_cap=cap) as client,
            client.websocket_connect("/ws", headers=WS_HEADERS) as socket,
        ):
            socket_auth(socket, "workbench")
            done = terminal(socket, start_turn(client, mode_override="fallback"))
            assert done["provider"] == "l0_template" and done["fallback_reason"] == expected
            assert client.post(PROBE).json()["error_code"] == expected
            assert client.get(CONFIG).json()["today_usage"]["light_calls"] == 2


def test_env_cap_and_keyring(settings, monkeypatch):
    monkeypatch.setenv("DAAM_RUNTIME_DAILY_CAP", "light:6,planning:0,heavy:1")
    assert Settings.from_env().daily_cap == DailyCap(6, 0, 1)
    for invalid in ("light:-1", "planning:", "light:1,light:4", "other:1"):
        monkeypatch.setenv("DAAM_RUNTIME_DAILY_CAP", invalid)
        with pytest.raises(ValueError, match="DAAM_RUNTIME_DAILY_CAP"):
            Settings.from_env()
    monkeypatch.delenv("DAAM_RUNTIME_DAILY_CAP")
    monkeypatch.setenv("DAAM_KEYRING_BACKEND", "typo")
    with pytest.raises(ValueError, match="DAAM_KEYRING_BACKEND"):
        Settings.from_env()


def test_failed_primary_consumes_last_slot_before_fallback(start_client, monkeypatch):
    async def failed(*_):
        yield {
            "event": "result",
            "result": {
                "status": "ERROR",
                "usage": {"input_tokens": 9, "output_tokens": 0},
            },
        }

    monkeypatch.setattr(proc, "agy_executable", lambda: "synthetic.exe")
    monkeypatch.setattr(proc, "agy_events", failed)
    with (
        start_client(llm_mode="live", daily_cap=DailyCap(light=1)) as client,
        client.websocket_connect("/ws", headers=WS_HEADERS) as socket,
    ):
        socket_auth(socket, "workbench")
        configure(client)
        done = terminal(socket, start_turn(client))
        assert done["provider"] == "l0_template" and done["fallback_reason"] == "daily_cap_reached"
        usage = client.get(CONFIG).json()["today_usage"]
        assert usage["light_calls"] == 1 and usage["input_tokens"] == 9
    with start_client(llm_mode="live", daily_cap=DailyCap(light=1)) as client:
        assert client.post(PROBE).json()["error_code"] == "daily_cap_reached"


def test_probe_uses_one_slot_and_never_displays_provider_body(start_client, monkeypatch):
    async def respond(request):
        assert request.headers["Authorization"] == "Bearer " + TEST_KEY
        return httpx.Response(
            200,
            json={
                "choices": [{"message": {"content": "Private reply"}}],
                "usage": {"prompt_tokens": 4, "completion_tokens": 2},
            },
        )

    monkeypatch.setattr(
        providers,
        "http_client",
        lambda: httpx.AsyncClient(
            transport=httpx.MockTransport(respond),
            trust_env=False,
        ),
    )
    with start_client(llm_mode="live", daily_cap=DailyCap(light=1)) as client:
        configure(client, fallback_enabled=False)
        result = client.post(PROBE)
        validate_api(result.json(), "TestFallbackResponse")
        assert result.json()["ok"] and result.json()["model"] == "local-test"
        assert TEST_KEY not in result.text and "Private reply" not in result.text
        assert client.post(PROBE).json()["error_code"] == "daily_cap_reached"
        usage = client.get(CONFIG).json()["today_usage"]
        assert (usage["light_calls"], usage["input_tokens"], usage["output_tokens"]) == (1, 4, 2)


def test_provider_echoing_a_split_key_does_not_leak(start_client, monkeypatch, caplog):
    def respond(_):
        events = (
            {"choices": [{"delta": {"content": part}}]} for part in (TEST_KEY[:4], TEST_KEY[4:])
        )
        data = "".join(f"data: {json.dumps(event)}\n\n" for event in events)
        return httpx.Response(200, text=data, headers={"content-type": "text/event-stream"})

    monkeypatch.setattr(
        providers,
        "http_client",
        lambda: httpx.AsyncClient(
            transport=httpx.MockTransport(respond),
            trust_env=False,
        ),
    )
    with (
        start_client(llm_mode="live") as client,
        client.websocket_connect("/ws", headers=WS_HEADERS) as socket,
    ):
        socket_auth(socket, "workbench")
        configure(client)
        done = terminal(socket, start_turn(client, mode_override="fallback"))
        assert done["provider"] == "l0_template" and done["fallback_reason"] == "invalid_response"
        assert TEST_KEY not in client.get(MESSAGES).text and TEST_KEY not in caplog.text


@pytest.mark.parametrize("shutdown", [False, True])
def test_silent_provider_conflict_and_cancellation(start_client, monkeypatch, shutdown):
    closed = Event()
    entered = Event()

    async def stalled(*_):
        try:
            entered.set()
            await asyncio.Event().wait()
            yield {}
        finally:
            closed.set()

    monkeypatch.setattr(proc, "agy_executable", lambda: "synthetic.exe")
    monkeypatch.setattr(proc, "agy_events", stalled)
    with (
        start_client(llm_mode="live") as client,
        client.websocket_connect("/ws", headers=WS_HEADERS) as socket,
    ):
        socket_auth(socket, "workbench")
        accepted = start_turn(client)
        assert receive(socket, "avatar.state_changed")["state"] == "thinking"
        assert entered.wait(2)
        assert client.post(CHAT, json={"message": "second"}).status_code == 409
        path = f"{CHAT}/{accepted['turn_id']}/cancel"
        if shutdown:
            assert client.post("/internal/shutdown", json={}).status_code == 202
        else:
            assert client.post(path).json()["status"] == "cancelled"
        assert closed.is_set()
        done = receive(socket, "chat.done")
        assert done["status"] == "cancelled" and done["full_text"] == ""
        assert client.get(MESSAGES).json()["messages"][-1]["content"] == ""
        assert receive(socket, "avatar.state_changed")["state"] == "idle"
        assert client.post(path).json()["status"] == "already_finished"
        if shutdown:
            assert client.post(CHAT, json={"message": "after shutdown"}).status_code == 409
        else:
            seen = []

            async def responds(_executable, messages, *_args):
                seen.extend(messages)
                yield {"event": "result", "result": {"status": "SUCCESS", "response": "Here."}}

            monkeypatch.setattr(proc, "agy_events", responds)
            terminal(socket, start_turn(client, message="After cancellation"))
            assert [message["content"] for message in seen if message["role"] != "system"] == [
                "Hello",
                "After cancellation",
            ]
