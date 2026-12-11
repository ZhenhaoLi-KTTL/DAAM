from pathlib import Path

import pytest

from scripts import check_invariants
from scripts.check_invariants import source_findings, tauri_findings

pytestmark = pytest.mark.invariant


@pytest.mark.parametrize(
    ("source", "expected"),
    [
        ('const target = "http://localhost:18765"; fetch(target);', "use 127.0.0.1"),
        ('const target = "//LOCALHOST:18765"; fetch(target);', "use 127.0.0.1"),
        ('const allowedOrigins = ["http://localhost:5173", "http://tauri.localhost"];', None),
        ('// const target = "http://localhost:18765";', None),
        ('const target = "http://tauri.localhost";', None),
        ('const target = "https://localhost.example";', None),
        (
            'const address = "http://" + "local" + "host" + ":18765"; fetch(address);',
            "use 127.0.0.1",
        ),
        (
            "const host = 'local' + 'host'; const address = 'ws://' + host + ':18765/ws';",
            "use 127.0.0.1",
        ),
        ('const wsHost = "local" + "host";', "use 127.0.0.1"),
        ('const allowedOrigins = ["http://" + "local" + "host" + ":5173"];', None),
        (
            "const params = new URLSearchParams({ token });\n\n"
            "const address = `${base}/ws?${params}`;\nnew WebSocket(address);",
            "WebSocket URL query credentials",
        ),
        (
            'const params = new URLSearchParams({ page: "1", "X-DAAM-Token": token });\n'
            "new WebSocket(`${target}?${params}`);",
            "WebSocket URL query credentials",
        ),
        ('new WebSocket("ws://127.0.0.1:18765/ws?token=placeholder");', "WebSocket URL query"),
        (
            'new WebSocket("ws://127.0.0.1:18765/ws" + "?" + "to" + "ken" + "=" + credential);',
            "WebSocket URL query",
        ),
        (
            "new URL(runtime.config.ws_url).searchParams.set('token', credential);",
            "WebSocket URL query",
        ),
        (
            "const url = new URL(runtime.config.ws_url);\nurl.searchParams.append('token', value);",
            "WebSocket URL query",
        ),
        (
            "const url = new URL(endpoint);\nurl.searchParams.set('to' + 'ken', value);\n"
            "new WebSocket(url.href);",
            "WebSocket URL query",
        ),
        ("const url = new URL(httpBase); url.searchParams.set('token', value); fetch(url);", None),
        ("const params = new URLSearchParams({ token }); fetch(`${target}?${params}`);", None),
        ("new WebSocket(runtime.config.ws_url); socket.send(JSON.stringify({ token }));", None),
    ],
)
def test_frontend_transport_gate(source, expected):
    findings = source_findings(Path("apps/desktop/src/transport/client.ts"), source)
    assert len(findings) == int(expected is not None)
    if expected:
        assert expected in findings[0][1]


@pytest.mark.parametrize(
    ("source", "expected"),
    [
        ("import os\nos.system(command)", "os.system"),
        ("from os import popen as run\nrun(command)", "os.popen"),
        ("import os as native\nnative.spawnv(mode, path, args)", "os.spawnv"),
        ("from os import execve as run\nrun(path, args, env)", "os.execve"),
        ("import os\nos.startfile(path)", "os.startfile"),
        ("import asyncio as aio\naio.create_subprocess_shell(command)", "create_subprocess_shell"),
        (
            "from asyncio import create_subprocess_exec\ncreate_subprocess_exec(command)",
            "create_subprocess_exec",
        ),
        ('__import__("sqlite3.dbapi2")', "may import sqlite3"),
        (
            'from importlib import import_module as load\nload(name="subprocess")',
            "may import subprocess",
        ),
        ('import importlib\nimportlib.import_module("smtplib")', "importing smtplib is forbidden"),
        ("run(command, shell=True)", "shell= must be the literal False"),
        ("run(command, shell=1)", "shell= must be the literal False"),
        ("run(command, shell=option)", "shell= must be the literal False"),
        ("run(command, shell=False)", None),
        ('__import__("json")', None),
    ],
)
def test_python_process_gate(source, expected):
    findings = source_findings(Path("backend/service.py"), source)
    assert len(findings) == int(expected is not None)
    if expected:
        assert expected in findings[0][1]


def test_import_gate_preserves_the_frozen_module_allowlists():
    assert not source_findings(Path("backend/core/db.py"), "import sqlite3")
    assert not source_findings(Path("backend/ai_runtime/proc.py"), '__import__("subprocess")')


def test_rust_lifetimes_do_not_consume_adjacent_comments():
    source = """fn borrow<'a>(value: &'a str) -> &'a str {
    // AUTOINCREMENT
    value
}
fn other<'b>(value: &'b str) {}
const FORBIDDEN: &str = "pythonw.exe";
"""
    findings = source_findings(Path("apps/desktop/src-tauri/src/example.rs"), source)
    assert findings == [(6, "pythonw.exe is forbidden")]


def test_jsx_apostrophes_do_not_consume_adjacent_comments():
    source = """const one = <span>That's one</span>;
    // AUTOINCREMENT
    const two = <span>It's two</span>;
    const url = 'http://localhost:18765';
    """
    findings = source_findings(Path("apps/desktop/src/components/example.tsx"), source)
    assert findings == [(4, "use 127.0.0.1 in frontend API/WS client URLs")]


@pytest.mark.parametrize(
    ("windows", "extra", "allowed"),
    [
        (["pet_window"], {}, True),
        (["pet_window", "bubble_window"], {}, False),
        (["*_window"], {}, False),
        (["pet_window"], {"webviews": ["bubble_window"]}, False),
        (["pet_window"], {"remote": {"urls": ["https://example.org"]}}, False),
    ],
)
def test_tauri_dragging_requires_only_the_pet_window(windows, extra, allowed):
    capability = {
        "windows": windows,
        "permissions": [{"identifier": "core:window:allow-start-dragging"}],
        **extra,
    }
    for form in (capability, [capability], {"capabilities": [capability]}):
        assert bool(tauri_findings(Path("daam-pet.json"), form)) != allowed


@pytest.mark.parametrize(
    ("dev_url", "allowed"),
    [
        ("http://127.0.0.1:5173", True),
        ("http://localhost:5173", False),
        ("http://127.0.0.1.example:5173", False),
        ("http://127.0.0.1@example.org:5173", False),
    ],
)
def test_tauri_dev_url_is_loopback(dev_url, allowed):
    findings = tauri_findings(Path("tauri.conf.json"), {"build": {"devUrl": dev_url}})
    assert bool(findings) != allowed


def test_private_ip_gate_scans_sample_assets_and_production_sources(tmp_path, monkeypatch, capsys):
    monkeypatch.setattr(check_invariants, "ROOT", tmp_path)
    monkeypatch.setattr(check_invariants, "check_contracts", lambda: [])
    assets = tmp_path / "assets/sample-pack"
    assets.mkdir(parents=True)
    (assets / "persona.yaml").write_text('name: "\\u666e\\u745e\\u585e\\u65af"', encoding="utf-8")
    (assets / "priestess.webp").write_bytes(b"\xff\x00")
    (assets / "generic.webp").write_bytes(b"\xff\x00")
    backend = tmp_path / "backend"
    backend.mkdir()
    (backend / "service.py").write_text("name = 'Arknights'\n", encoding="utf-8")
    (backend / "test_fixture.py").write_text("name = 'Arknights'\n", encoding="utf-8")

    assert check_invariants.main() == 1
    output = capsys.readouterr().out
    assert "persona.yaml:1: restricted third-party term" in output
    assert "priestess.webp: restricted third-party term" in output
    assert "service.py:1: restricted third-party term" in output
    assert "generic.webp:" not in output and "test_fixture.py:" not in output
