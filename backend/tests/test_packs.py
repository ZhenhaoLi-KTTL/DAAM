import json
import os

import pytest
import yaml
from fastapi.testclient import TestClient
from jsonschema import Draft202012Validator, FormatChecker

from backend.app import create_app
from backend.config import Settings
from backend.persona_memory.packs import discover_packs, pack_file
from backend.tests.test_runtime import HOST, HTTP_HEADERS, ORIGIN, ROOT, TOKEN, WS_HEADERS
from scripts._probe_process import isolated_workspace

SAMPLE_ID = "daam-sample-lumen"
PRIVATE_ID = "local-lamp"
PACKS = "/api/v1/packs"

pytestmark = pytest.mark.invariant


def write_pack(directory, manifest):
    directory.mkdir(parents=True, exist_ok=True)
    (directory / "pack.json").write_text(json.dumps(manifest), encoding="utf-8")
    return directory


@pytest.fixture
def pack_repo():
    with isolated_workspace() as repo:
        manifest_text = (ROOT / "assets/sample-pack/pack.json").read_text(encoding="utf-8")
        manifest = json.loads(manifest_text)
        write_pack(repo / "assets/sample-pack", manifest)
        manifest.update(id=PRIVATE_ID, name="Local lamp", is_sample=False)
        manifest["files"].update(persona="persona.yaml", templates="templates.yaml")
        manifest["avatar"]["fsm_states"]["idle"]["asset"] = "images/idle.svg"
        user_root = repo / "user_data/characters"
        pack = write_pack(user_root / PRIVATE_ID, manifest)
        (pack / "images").mkdir()
        (pack / "images/idle.svg").write_text(
            '<svg xmlns="http://www.w3.org/2000/svg"></svg>', encoding="utf-8"
        )
        (pack / "persona.yaml").write_text(
            yaml.safe_dump(
                {
                    "schema_version": 1,
                    "kind": "persona",
                    "character_id": PRIVATE_ID,
                    "system_prompt": "Keep it local.",
                    "style_rules": [],
                    "few_shot_examples": [],
                    "default_greeting": "Hello.",
                }
            ),
            encoding="utf-8",
        )
        (pack / "templates.yaml").write_text(
            yaml.safe_dump(
                {
                    "schema_version": 1,
                    "kind": "templates",
                    "poke": [{"text": "Private poke.", "avatar_state": "sleepy"}],
                    "greeting": ["Private greeting."],
                    "checkin_success": {"default": ["Recorded."]},
                    "grace_shield_used": ["Shield."],
                    "reminder_default": ["Reminder."],
                    "offline_fallback": ["Offline."],
                    "daily_cap_reached": ["Limit reached."],
                    "kill_switch_dnd": ["Quiet mode."],
                }
            ),
            encoding="utf-8",
        )

        broken = json.loads(manifest_text)
        broken.update(id="bad-yaml", is_sample=False, files={"templates": "templates.yaml"})
        broken_pack = write_pack(user_root / "bad-yaml", broken)
        (broken_pack / "templates.yaml").write_text(
            "kind: templates\npoke: [not an object]", encoding="utf-8"
        )
        broken.update(id="unsafe-path", files={"persona": "../persona.yaml"})
        write_pack(user_root / "unsafe-path", broken)
        broken.update(id="missing-file", files={"persona": "missing.yaml"})
        write_pack(user_root / "missing-file", broken)
        yield repo


def build_client(settings, database, repo):
    app = create_app(settings, database, lambda: None, repo_root=repo)
    return TestClient(app, base_url=f"http://{HOST}")


def validate_api(payload, schema):
    api = json.loads((ROOT / "docs/contracts/openapi.json").read_text(encoding="utf-8"))
    Draft202012Validator(
        {
            "$ref": f"#/components/schemas/{schema}",
            "components": api["components"],
        }
    ).validate(payload)


def socket_auth(socket, role):
    socket.send_json({"type": "auth", "token": TOKEN, "window": role})
    assert socket.receive_json()["type"] == "auth_ok"


def receive(socket, frame_type):
    schema = json.loads(
        (ROOT / "docs/contracts/ws_protocol.schema.json").read_text(encoding="utf-8")
    )
    frame = socket.receive_json()
    Draft202012Validator(schema, format_checker=FormatChecker()).validate(frame)
    assert frame["type"] == frame_type
    return frame


def test_discovery_reports_broken_packs_and_rejects_duplicate_ids(pack_repo):
    source = pack_repo / "user_data/characters" / PRIVATE_ID
    copied = json.loads((source / "pack.json").read_text(encoding="utf-8"))
    copied.update(id=SAMPLE_ID, files={})
    copied["avatar"]["fsm_states"]["idle"]["asset"] = None
    write_pack(pack_repo / "user_data/characters/shadow", copied)
    packs = discover_packs(pack_repo)
    assert [pack.id for pack in packs if pack.manifest] == [SAMPLE_ID, PRIVATE_ID]
    bad = {pack.id: pack.validation_error for pack in packs if not pack.manifest}
    assert "fails schema validation" in bad["bad-yaml"]
    assert "fails schema validation" in bad["unsafe-path"]
    assert "Missing pack file" in bad["missing-file"]
    assert "Duplicate character pack id" in bad["shadow"]


def test_chat_uses_pinned_persona_and_character_scoped_hlc_pages(
    settings, database, pack_repo, monkeypatch
):
    from dataclasses import replace

    from backend.ai_runtime import proc
    from backend.config import DailyCap

    persona_file = pack_repo / "user_data/characters" / PRIVATE_ID / "persona.yaml"
    persona = yaml.safe_load(persona_file.read_text("utf-8"))
    persona.update(
        style_rules=["Keep it short."],
        few_shot_examples=[
            {
                "user": "Example question",
                "assistant": "Example response",
            }
        ],
    )
    persona_file.write_text(yaml.safe_dump(persona), "utf-8")
    prompts = []

    async def synthetic(_exe, messages, _dir, _timeout):
        prompts.append(messages)
        yield {
            "event": "result",
            "result": {
                "response": "One reply",
                "status": "SUCCESS",
                "usage": {"input_tokens": 5, "output_tokens": 2},
            },
        }

    monkeypatch.setattr(proc, "agy_executable", lambda: "synthetic.exe")
    monkeypatch.setattr(proc, "agy_events", synthetic)
    with (
        build_client(
            replace(settings, llm_mode="live", daily_cap=DailyCap(light=2)), database, pack_repo
        ) as client,
        client.websocket_connect("/ws", headers=WS_HEADERS) as socket,
    ):
        socket_auth(socket, "workbench")

        def say(text, **params):
            turn = client.post(
                "/api/v1/chat/turns", headers=HTTP_HEADERS, json={"message": text, **params}
            )
            assert turn.status_code == 202
            assert receive(socket, "avatar.state_changed")["state"] == "thinking"
            assert receive(socket, "avatar.state_changed")["state"] == "speaking"
            receive(socket, "chat.delta")
            done = receive(socket, "chat.done")
            assert receive(socket, "avatar.state_changed")["state"] == "idle"
            return done

        def history(**params):
            response = client.get("/api/v1/chat/messages", headers=HTTP_HEADERS, params=params)
            assert response.status_code == 200
            validate_api(response.json(), "ChatMessagesResponse")
            return response.json()

        say("Only the sample knows this")
        client.post(f"{PACKS}/active", headers=HTTP_HEADERS, json={"pack_id": PRIVATE_ID})
        receive(socket, "pack.switched")
        assert history()["messages"] == []
        assert say("Private question")["usage"] == {"input_tokens": 5, "output_tokens": 2}
        assert "Keep it local." in prompts[-1][0]["content"]
        assert "Keep it short." in prompts[-1][0]["content"]
        assert prompts[-1][1:] == [
            {"role": "user", "content": "Example question"},
            {"role": "assistant", "content": "Example response"},
            {"role": "user", "content": "Private question"},
        ]
        assert say("L0", mode_override="l0")["full_text"] == "Offline."
        database.set_state("kill_switch_mode", "kill")
        assert say("Quiet")["full_text"] == "Quiet mode."
        database.set_state("kill_switch_mode", "normal")
        assert say("One more")["full_text"] == "Limit reached."
        page = history(limit=3)
        older = history(limit=5, before_hlc=page["messages"][0]["updated_hlc"])
        assert page["has_more"] and not older["has_more"]
        all_rows = older["messages"] + page["messages"]
        stamps = [row["updated_hlc"] for row in all_rows]
        assert len(set(stamps)) == 8 and stamps == sorted(stamps)
        assert all(row["character_id"] == PRIVATE_ID for row in all_rows)
        sample = history(pack_id=SAMPLE_ID)
        assert len(sample["messages"]) == 2 and sample["messages"][0]["content"].startswith("Only")
        for limit in (0, 101):
            assert (
                client.get(
                    "/api/v1/chat/messages", headers=HTTP_HEADERS, params={"limit": limit}
                ).status_code
                == 422
            )


@pytest.mark.parametrize(
    "relative",
    [
        "../outside.svg",
        "/images/idle.svg",
        "images\\idle.svg",
        "images/../idle.svg",
        "images//idle.svg",
        "images/idle.svg:stream",
        "NUL.svg",
        "images./idle.svg",
        "C:/x.svg",
    ],
)
def test_safe_pack_path_rejects_unsafe_windows_paths(pack_repo, relative):
    root = (pack_repo / "user_data/characters" / PRIVATE_ID).resolve()
    with pytest.raises(ValueError, match="Invalid character pack path"):
        pack_file(root, relative)


def test_switch_during_stream_keeps_partial_cancelled_reply_in_original_history(
    settings, database, pack_repo, monkeypatch
):
    import asyncio
    from dataclasses import replace

    from backend.ai_runtime import proc

    async def streaming(*_):
        yield {
            "event": "step_update",
            "step_update": {
                "step_type": "agent_response",
                "text_delta": "Partial reply",
            },
        }
        await asyncio.Event().wait()

    monkeypatch.setattr(proc, "agy_executable", lambda: "synthetic.exe")
    monkeypatch.setattr(proc, "agy_events", streaming)
    with (
        build_client(replace(settings, llm_mode="live"), database, pack_repo) as client,
        client.websocket_connect("/ws", headers=WS_HEADERS) as socket,
    ):
        socket_auth(socket, "workbench")
        started = client.post("/api/v1/chat/turns", headers=HTTP_HEADERS, json={"message": "Hi"})
        turn = started.json()["turn_id"]
        assert receive(socket, "avatar.state_changed")["state"] == "thinking"
        assert receive(socket, "avatar.state_changed")["state"] == "speaking"
        assert receive(socket, "chat.delta")["delta"] == "Partial reply"
        client.post(f"{PACKS}/active", headers=HTTP_HEADERS, json={"pack_id": PRIVATE_ID})
        assert receive(socket, "pack.switched")["pack_id"] == PRIVATE_ID
        assert receive(socket, "avatar.state_changed")["state"] == "idle"
        cancelled = client.post(f"/api/v1/chat/turns/{turn}/cancel", headers=HTTP_HEADERS)
        assert cancelled.json()["status"] == "cancelled"
        done = receive(socket, "chat.done")
        assert done["status"] == "cancelled" and done["full_text"] == "Partial reply"
        history = "/api/v1/chat/messages"
        assert not client.get(history, headers=HTTP_HEADERS).json()["messages"]
        original = client.get(history, headers=HTTP_HEADERS, params={"pack_id": SAMPLE_ID})
        assert [r["content"] for r in original.json()["messages"]] == ["Hi", "Partial reply"]


def test_safe_pack_path_rejects_a_linked_directory(pack_repo):
    root = (pack_repo / "user_data/characters" / PRIVATE_ID).resolve()
    outside = pack_repo / "outside"
    outside.mkdir()
    (outside / "other.svg").write_text("<svg/>", encoding="utf-8")
    link = root / "images" / "foreign"
    if os.name == "nt":
        import _winapi

        _winapi.CreateJunction(str(outside), str(link))
    else:
        link.symlink_to(outside, target_is_directory=True)
    with pytest.raises(ValueError, match="cannot use links"):
        pack_file(root, "images/foreign/other.svg")


def test_pack_http_endpoints_and_persisted_switch(settings, database, pack_repo):
    image = f"{PACKS}/{PRIVATE_ID}/assets/images/idle.svg"
    with (
        build_client(settings, database, pack_repo) as client,
        client.websocket_connect("/ws", headers=WS_HEADERS) as pet,
        client.websocket_connect("/ws", headers=WS_HEADERS) as workbench,
    ):
        socket_auth(pet, "pet")
        socket_auth(workbench, "workbench")
        assert client.get(PACKS).status_code == 401
        listing = client.get(PACKS, headers=HTTP_HEADERS)
        assert listing.status_code == 200
        validate_api(listing.json(), "PackListResponse")
        assert listing.json()["active_pack_id"] == SAMPLE_ID
        invalid = next(pack for pack in listing.json()["packs"] if pack["id"] == "bad-yaml")
        assert not invalid["valid"] and invalid["validation_error"] and invalid["manifest"] is None

        assert client.get(f"{image}?token={TOKEN}").status_code == 401
        asset = client.get(image, headers=HTTP_HEADERS)
        assert asset.status_code == 200 and asset.content.startswith(b"<svg")
        assert asset.headers["content-type"] == "image/svg+xml"
        assert asset.headers["cache-control"] == "no-store"
        for path in ("%2e%2e%2Foutside.svg", "images%5Cidle.svg", "images/idle.svg%3Astream"):
            response = client.get(f"{PACKS}/{PRIVATE_ID}/assets/{path}", headers=HTTP_HEADERS)
            assert response.status_code == 400
        for path in ("persona.yaml", "images/missing.svg"):
            response = client.get(f"{PACKS}/{PRIVATE_ID}/assets/{path}", headers=HTTP_HEADERS)
            assert response.status_code == 404

        malformed = client.post(
            f"{PACKS}/active",
            headers={**HTTP_HEADERS, "content-type": "application/json"},
            content="{",
        )
        assert malformed.status_code == 400
        for pack_id, status in (("bad-yaml", 422), ("unknown-pack", 404), ("../bad", 422)):
            result = client.post(f"{PACKS}/active", headers=HTTP_HEADERS, json={"pack_id": pack_id})
            assert result.status_code == status
        result = client.post(f"{PACKS}/active", headers=HTTP_HEADERS, json={"pack_id": PRIVATE_ID})
        assert result.status_code == 200
        validate_api(result.json(), "SetActivePackResponse")
        assert result.json()["previous_pack_id"] == SAMPLE_ID
        for socket in (pet, workbench):
            event = receive(socket, "pack.switched")
            assert event["pack_id"] == PRIVATE_ID and event["previous_pack_id"] == SAMPLE_ID

    assert database.get_state("active_pack_id") == PRIVATE_ID
    with build_client(settings, database, pack_repo) as client:
        assert client.get(PACKS, headers=HTTP_HEADERS).json()["active_pack_id"] == PRIVATE_ID


def test_browser_preflight_checks_transport_before_bypassing_auth(settings, database, pack_repo):
    preflight = [("origin", ORIGIN), ("access-control-request-method", "PATCH")]
    with build_client(settings, database, pack_repo) as client:
        ok = client.options(PACKS, headers=preflight)
        assert ok.status_code == 200
        assert (
            ok.headers["access-control-allow-methods"] == "GET, POST, PUT, PATCH, DELETE, OPTIONS"
        )
        assert client.options(PACKS, headers=[*preflight, ("host", "invalid")]).status_code == 403
        duplicate = client.options(PACKS, headers=[*preflight, ("origin", ORIGIN)])
        assert duplicate.status_code == 403
        assert "access-control-allow-origin" not in duplicate.headers


def test_l0_interactions_broadcast_and_snapshot_current_bubble(
    settings, database, pack_repo, monkeypatch
):
    monkeypatch.setenv("DAAM_SAFE_MODE", "1")
    settings = Settings.from_env()
    with (
        build_client(settings, database, pack_repo) as client,
        client.websocket_connect("/ws", headers=WS_HEADERS) as pet,
        client.websocket_connect("/ws", headers=WS_HEADERS) as bubble,
    ):
        socket_auth(pet, "pet")
        socket_auth(bubble, "bubble")

        def both(frame_type):
            first = receive(pet, frame_type)
            second = receive(bubble, frame_type)
            assert {k: v for k, v in first.items() if k != "ts"} == {
                k: v for k, v in second.items() if k != "ts"
            }
            return first

        pet.send_json({"type": "pet.interact", "action": "poke"})
        assert both("avatar.state_changed")["state"] == "happy"
        first = both("bubble.show")["bubble"]
        sample = json.loads((ROOT / "assets/sample-pack/pack.json").read_text(encoding="utf-8"))
        assert first["text"] == sample["l0_templates"]["poke"]

        response = client.post(
            f"{PACKS}/active", headers=HTTP_HEADERS, json={"pack_id": PRIVATE_ID}
        )
        assert response.status_code == 200
        both("pack.switched")
        assert both("bubble.dismiss")["bubble_id"] == first["bubble_id"]
        assert both("avatar.state_changed")["state"] == "idle"

        pet.send_json({"type": "pet.interact", "action": "poke"})
        assert both("avatar.state_changed")["state"] == "sleepy"
        current = both("bubble.show")["bubble"]
        assert current["text"] == "Private poke."

        bubble.send_json(
            {
                "type": "bubble.action",
                "bubble_id": first["bubble_id"],
                "action_id": "dismiss",
                "request_id": "stale",
            }
        )
        assert receive(bubble, "error")["request_id"] == "stale"
        pet.send_json({"type": "state.sync_request"})
        snapshot = receive(pet, "state.snapshot")
        assert snapshot["active_bubble"] == current
        assert snapshot["active_pack_id"] == PRIVATE_ID
        assert snapshot["active_provider"] == "l0_template" and snapshot["safe_mode"] is True

        bubble.send_json(
            {"type": "bubble.action", "bubble_id": current["bubble_id"], "action_id": "acknowledge"}
        )
        dismissed = both("bubble.dismiss")
        assert dismissed["bubble_id"] == current["bubble_id"]
        assert dismissed["reason"] == "user_action"
        bubble.send_json({"type": "window.ready", "window": "bubble"})
        assert receive(bubble, "state.snapshot")["active_bubble"] is None

        for action, expected in (
            ("drag_start", "listening"),
            ("drag_end", "idle"),
            ("double_click", "listening"),
            ("click", "happy"),
        ):
            pet.send_json({"type": "pet.interact", "action": action})
            assert both("avatar.state_changed")["state"] == expected
            if action == "double_click":
                assert both("workbench.navigate")["route"] == "today"
            if action == "click":
                greeting = both("bubble.show")["bubble"]
                assert greeting["text"] == "Private greeting."
                bubble.send_json(
                    {
                        "type": "bubble.action",
                        "bubble_id": greeting["bubble_id"],
                        "action_id": "dismiss",
                    }
                )
                assert both("bubble.dismiss")["bubble_id"] == greeting["bubble_id"]
