from pathlib import Path

import pytest

from scripts.check_invariants import source_findings

pytestmark = pytest.mark.invariant


@pytest.mark.parametrize(
    ("source", "expected"),
    [
        ('const target = "http://localhost:18765"; fetch(target);', "use 127.0.0.1"),
        ('const target = "//LOCALHOST:18765"; fetch(target);', "use 127.0.0.1"),
        ('const allowedOrigins = ["http://localhost:5173", "http://tauri.localhost"];', None),
        ('// const target = "http://localhost:18765";', None),
        ('const target = "http://tauri.localhost";', None),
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
