import json
from concurrent.futures import ThreadPoolExecutor
from pathlib import Path
from unittest.mock import Mock, call

import pytest
from fastapi.testclient import TestClient
from jsonschema import Draft202012Validator, FormatChecker
from starlette.websockets import WebSocketDisconnect

from backend import launcher
from backend.app import create_app
from backend.config import Settings
from backend.core.db import Database

ROOT = Path(__file__).resolve().parents[2]
TOKEN = "ab" * 32
HOST = "127.0.0.1:18000"
ORIGIN = "http://localhost:5173"
HTTP_HEADERS = {"host": HOST, "origin": ORIGIN, "X-DAAM-Token": TOKEN}
WS_HEADERS = {"host": HOST, "origin": ORIGIN}
pytestmark = pytest.mark.invariant


@pytest.fixture
def transport(settings, database):
    exit_requests = []
    app = create_app(settings, database, lambda: exit_requests.append(True))

    async def failed_health():
        raise RuntimeError("synthetic health failure")

    app.app.add_api_route("/broken", failed_health)
    with TestClient(app, base_url=f"http://{HOST}", raise_server_exceptions=False) as client:
        yield client, exit_requests


def test_settings_follow_env_and_do_not_expose_token(settings, monkeypatch):
    assert settings.port == 0
    assert settings.llm_mode == "replay"
    assert ORIGIN in settings.origins
    assert TOKEN not in repr(settings)
    monkeypatch.setenv("DAAM_DEV_PORT", "")
    monkeypatch.setenv("DAAM_VITE_PORT", "")
    defaults = Settings.from_env()
    assert defaults.port == 18765
    assert defaults.origins[-2:] == ("http://127.0.0.1:5173", "http://localhost:5173")
    monkeypatch.setenv("DAAM_VITE_PORT", "5179")
    dev = Settings.from_env()
    assert dev.port == 18765
    assert dev.origins[-2:] == ("http://127.0.0.1:5179", "http://localhost:5179")
    monkeypatch.setenv("DAAM_DEV_MODE", "0")
    monkeypatch.setenv("DAAM_DEV_PORT", "18765")
    prod = Settings.from_env()
    assert prod.port == 0
    assert prod.origins == ("http://tauri.localhost", "https://tauri.localhost")
    assert prod.llm_mode == "mock"
    monkeypatch.setenv("DAAM_AUTH_TOKEN", "invalid")
    with pytest.raises(ValueError, match="DAAM_AUTH_TOKEN"):
        Settings.from_env()


def test_launcher_retries_fixed_port_after_exclusive_bind_errors(monkeypatch):
    listener = Mock()
    errors = [OSError("address in use"), OSError("access denied")]
    errors[0].winerror, errors[1].winerror = 10048, 10013
    listener.bind.side_effect = [*errors, None]
    sleep = Mock()
    monkeypatch.setattr(launcher, "sleep", sleep)
    monkeypatch.setattr(launcher.socket, "SO_EXCLUSIVEADDRUSE", -5, raising=False)

    launcher._bind_listener(listener, 18765)

    assert listener.mock_calls == [
        call.setsockopt(launcher.socket.SOL_SOCKET, -5, 1),
        *[call.bind(("127.0.0.1", 18765))] * 3,
    ]
    assert sleep.call_args_list == [call(0.05), call(0.1)]


@pytest.mark.parametrize(
    ("port", "winerror", "attempts"), [(0, 10048, 1), (18765, 10049, 1), (18765, 10013, 6)]
)
def test_launcher_surfaces_bind_errors_after_bounded_retries(monkeypatch, port, winerror, attempts):
    listener = Mock()
    error = OSError("bind failed")
    error.winerror = winerror
    listener.bind.side_effect = error
    sleep = Mock()
    monkeypatch.setattr(launcher, "sleep", sleep)

    with pytest.raises(OSError) as failed:
        launcher._bind_listener(listener, port)

    assert failed.value is error
    assert listener.bind.call_args_list == [call(("127.0.0.1", port))] * attempts
    assert sleep.call_count == attempts - 1
    assert sum(item.args[0] for item in sleep.call_args_list) <= 1.5


def test_sqlite_wal_foreign_keys_and_rollback(settings):
    db = Database(settings.data_dir / "daam.db")
    db.initialize()
    with db.read() as reader:
        assert reader.execute("PRAGMA journal_mode").fetchone() == ("wal",)
        assert reader.execute("PRAGMA foreign_keys").fetchone() == (1,)
        assert reader.execute("PRAGMA busy_timeout").fetchone() == (5000,)
        assert reader.execute("PRAGMA synchronous").fetchone() == (1,)
        assert reader.execute("PRAGMA query_only").fetchone() == (1,)
    with db.write() as writer:
        assert writer.in_transaction
        assert writer.isolation_level is None
        writer.execute("CREATE TABLE counters (count INTEGER NOT NULL)")
        writer.execute("INSERT INTO counters VALUES (0)")
    with pytest.raises(ValueError), db.write() as writer:
        writer.execute("UPDATE counters SET count = 99")
        raise ValueError

    def increment(_):
        with db.write() as writer:
            writer.execute("UPDATE counters SET count = count + 1")

    with ThreadPoolExecutor(max_workers=4) as workers:
        assert len(list(workers.map(increment, range(12)))) == 12
    with db.read() as reader:
        assert reader.execute("SELECT count FROM counters").fetchone() == (12,)
    db.checkpoint()


def test_http_auth_and_cors_on_success_and_errors(transport):
    client, _ = transport
    preflight = client.options(
        "/health",
        headers={
            "origin": ORIGIN,
            "access-control-request-method": "GET",
            "access-control-request-headers": "X-DAAM-Token",
        },
    )
    assert preflight.status_code == 200
    assert preflight.headers["access-control-allow-origin"] == ORIGIN
    assert client.options("/health").status_code == 204

    scenarios = [
        ("/health", {"origin": ORIGIN}, 401),
        ("/health", {**HTTP_HEADERS, "X-DAAM-Token": "00" * 32}, 401),
        ("/health", {**HTTP_HEADERS, "host": "localhost"}, 403),
        ("/broken", HTTP_HEADERS, 500),
        ("/health", HTTP_HEADERS, 200),
    ]
    for path, headers, status in scenarios:
        response = client.get(path, headers=headers)
        assert response.status_code == status
        assert response.headers["access-control-allow-origin"] == ORIGIN
    denied = client.get("/health", headers={**HTTP_HEADERS, "origin": "https://example.invalid"})
    assert denied.status_code == 403
    assert "access-control-allow-origin" not in denied.headers


@pytest.mark.parametrize(
    ("path", "headers"),
    [
        ("/ws?token=placeholder", WS_HEADERS),
        ("/ws", {"host": HOST}),
        ("/ws", {**WS_HEADERS, "origin": "https://example.invalid"}),
        ("/ws", {**WS_HEADERS, "host": "localhost"}),
    ],
)
def test_ws_enforces_transport_allowlist(transport, path, headers):
    client, _ = transport
    with client.websocket_connect(path, headers=headers) as websocket:
        with pytest.raises(WebSocketDisconnect) as closed:
            websocket.receive_json()
    assert closed.value.code == 4003


@pytest.mark.parametrize(
    "frame",
    [
        {"type": "ping"},
        {"type": "auth", "token": "00" * 32, "window": "pet"},
        {"type": "auth", "token": TOKEN, "window": "pet", "unknown": True},
    ],
)
def test_ws_requires_valid_auth_in_first_frame(transport, frame):
    client, _ = transport
    with client.websocket_connect("/ws", headers=WS_HEADERS) as websocket:
        websocket.send_json(frame)
        with pytest.raises(WebSocketDisconnect) as closed:
            websocket.receive_json()
    assert closed.value.code == 4001


def test_ws_closes_idle_unauthenticated_peer(transport):
    client, _ = transport
    with client.websocket_connect("/ws", headers=WS_HEADERS) as websocket:
        with pytest.raises(WebSocketDisconnect) as closed:
            websocket.receive_json()
    assert closed.value.code == 4001


def test_ws_keeps_the_window_role_bound_to_authentication(transport):
    client, _ = transport
    with client.websocket_connect("/ws", headers=WS_HEADERS) as websocket:
        websocket.send_json({"type": "auth", "token": TOKEN, "window": "pet"})
        assert websocket.receive_json()["type"] == "auth_ok"
        websocket.send_json({"type": "window.ready", "window": "workbench"})
        with pytest.raises(WebSocketDisconnect) as closed:
            websocket.receive_json()
    assert closed.value.code == 4002


def test_shutdown_notifies_all_authenticated_windows_once(transport):
    client, exit_requests = transport
    schema = json.loads((ROOT / "docs/contracts/ws_protocol.schema.json").read_text())
    validator = Draft202012Validator(schema, format_checker=FormatChecker())
    with (
        client.websocket_connect("/ws", headers=WS_HEADERS) as pet,
        client.websocket_connect("/ws", headers=WS_HEADERS) as bubble,
        client.websocket_connect("/ws", headers=WS_HEADERS) as workbench,
    ):
        for role, websocket in (("pet", pet), ("bubble", bubble), ("workbench", workbench)):
            websocket.send_json({"type": "auth", "token": TOKEN, "window": role})
            ack = websocket.receive_json()
            validator.validate(ack)
            assert (ack["type"], ack["window"]) == ("auth_ok", role)
            websocket.send_json({"type": "window.ready", "window": role})
            snapshot = websocket.receive_json()
            validator.validate(snapshot)
            assert snapshot["type"] == "state.snapshot"
            assert snapshot["active_pack_id"] == "daam-sample-lumen"

        pet.send_json({"type": "ping"})
        pong = pet.receive_json()
        validator.validate(pong)
        assert pong["type"] == "pong"

        response = client.post("/internal/shutdown", json={})
        assert response.status_code == 401
        assert not exit_requests
        response = client.post(
            "/internal/shutdown", json={"reason": "restart"}, headers=HTTP_HEADERS
        )
        assert response.status_code == 202
        assert response.json() == {"status": "shutting_down"}
        for websocket in (pet, bubble, workbench):
            message = websocket.receive_json()
            validator.validate(message)
            assert (message["type"], message["reason"]) == ("system.shutdown", "restart")
            with pytest.raises(WebSocketDisconnect) as closed:
                websocket.receive_json()
            assert closed.value.code == 1001
        assert client.post("/internal/shutdown", json={}, headers=HTTP_HEADERS).status_code == 202
        assert exit_requests == [True]


def test_shutdown_notifies_healthy_windows_when_one_peer_disconnected(settings, database):
    exit_requests = []
    failed_writes = []
    app = create_app(settings, database, lambda: exit_requests.append(True))

    async def disconnect_during_shutdown(scope, receive, send):
        if scope["type"] != "websocket" or (b"x-test-disconnect", b"1") not in scope["headers"]:
            await app(scope, receive, send)
            return

        async def send_to_disconnected_peer(message):
            if message["type"] == "websocket.send":
                if json.loads(message["text"])["type"] == "system.shutdown":
                    failed_writes.append(True)
                    raise OSError("peer disconnected before the receive loop noticed")
            await send(message)

        await app(scope, receive, send_to_disconnected_peer)

    with (
        TestClient(disconnect_during_shutdown, base_url=f"http://{HOST}") as client,
        client.websocket_connect("/ws", headers=WS_HEADERS) as pet,
        client.websocket_connect("/ws", headers={**WS_HEADERS, "x-test-disconnect": "1"}) as bubble,
        client.websocket_connect("/ws", headers=WS_HEADERS) as workbench,
    ):
        for role, websocket in (("pet", pet), ("bubble", bubble), ("workbench", workbench)):
            websocket.send_json({"type": "auth", "token": TOKEN, "window": role})
            assert websocket.receive_json()["type"] == "auth_ok"

        response = client.post("/internal/shutdown", json={}, headers=HTTP_HEADERS)
        assert response.status_code == 202
        assert failed_writes == [True]
        assert exit_requests == [True]
        for websocket in (pet, workbench):
            frame = websocket.receive_json()
            assert (frame["type"], frame["reason"]) == ("system.shutdown", "app_exit")
            with pytest.raises(WebSocketDisconnect) as closed:
                websocket.receive_json()
            assert closed.value.code == 1001
