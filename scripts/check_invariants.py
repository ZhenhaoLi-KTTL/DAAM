"""Check the M0 frozen contracts and production source red lines."""

import ast
import json
import os
import re
import unicodedata
from pathlib import Path

from jsonschema import Draft202012Validator
from jsonschema.exceptions import SchemaError

ROOT = Path(__file__).resolve().parents[1]
FRONTEND = Path("apps/desktop/src")
PRODUCTION_ROOTS = (Path("backend"), FRONTEND, Path("apps/desktop/src-tauri"))
SOURCE_SUFFIXES = {".py", ".pyi", ".rs", ".sql", ".ts", ".tsx", ".js", ".jsx", ".mjs", ".cjs"}
EXCLUDED_DIRS = {"__pycache__", "__tests__", "tests", "node_modules", "target", "dist", "gen"}
REQUIRED_CONTRACTS = {"runtime_ipc.json", "ws_protocol.schema.json", "pack.schema.json"}
IMPORT_ALLOWLIST = {
    "sqlite3": Path("backend/core/db.py"),
    "subprocess": Path("backend/ai_runtime/proc.py"),
}
PRIVATE_IP = re.compile(
    r"普瑞[塞赛]斯|明日方舟|(?<![a-z0-9])(?:arknights|priestess)(?![a-z0-9])",
    re.IGNORECASE,
)
DOUBLE = r'"(?:\\.|[^"\\])*"'
LINE_SINGLE = r"'(?:\\\r?\n|\\.|[^'\\\r\n])*'"
RUST_CHAR = r"""'(?:[^'\\\r\n]|\\(?:x[0-9A-Fa-f]{2}|u\{[0-9A-Fa-f_]+\}|[^\r\n]))'"""
SQL_SINGLE = r"'(?:''|[^'])*'"
TRIPLE_QUOTES = r"""\"\"\"[\s\S]*?\"\"\"|'''[\s\S]*?'''"""
TEMPLATE = r"\x60(?:\\.|[^\x60\\])*\x60"
JS_COMMENTS = r"|/\*[\s\S]*?\*/|//[^\n]*"
COMMENT_PATTERNS = {
    ".py": re.compile(rf"({TRIPLE_QUOTES}|{DOUBLE}|{LINE_SINGLE})|#[^\n]*"),
    ".sql": re.compile(rf"({DOUBLE}|{SQL_SINGLE})|--[^\n]*|/\*[\s\S]*?\*/"),
    ".rs": re.compile(rf"({DOUBLE}|{RUST_CHAR})" + JS_COMMENTS),
}
DEFAULT_COMMENTS = re.compile(rf"({DOUBLE}|{LINE_SINGLE}|{TEMPLATE}|(?<=:)//)" + JS_COMMENTS)
SOURCE_RULES = {
    "AUTOINCREMENT is forbidden": re.compile(r"\bAUTOINCREMENT\b", re.IGNORECASE),
    "pythonw.exe is forbidden": re.compile(r"\bpythonw\.exe\b", re.IGNORECASE),
}
LOCALHOST_URL = re.compile(r"//localhost\b", re.IGNORECASE)
LOCALHOST_CLIENT_HOST = re.compile(
    r"""\b(?:api|http|ws|websocket|backend)_?host(?:name)?\s*[:=]\s*['"`]localhost['"`]""",
    re.IGNORECASE,
)
ALLOWLIST_ASSIGNMENT = re.compile(
    r"(?i)\b(?:no_proxy|(?:dev_?)?(?:cors_?)?"
    r"(?:allow(?:ed)?_?origins|origins_?allowlist|origin_?allowlist|cors_?allowlist))"
    r"\b\s*[:=]\s*(?:\[[^\]]*\]|[^\n;]*)"
)
WS_TARGET = re.compile(
    r"\bwss?://|\bWebSocket\s*\(|\b(?:ws|websocket)_?(?:url|endpoint|uri|base)\w*",
    re.IGNORECASE,
)
WS_CONSTRUCTOR = re.compile(r"\bWebSocket\s*\(")
QUERY_KEY = r"(?:token|auth|access_token|x-daam-token)"
WS_QUERY = re.compile(
    rf"[?&]{QUERY_KEY}\s*="
    rf"""|(?:URLSearchParams|(?:searchParams|query_params)\.(?:set|append))"""
    rf"""\s*\(\s*['"]?{QUERY_KEY}\b['"]?"""
    rf"""|(?P<params>URLSearchParams\s*\(\s*\{{\s*(?:[^{{}}]*?,\s*)?"""
    rf"""['"]?{QUERY_KEY}['"]?\s*(?=[:,}}]))""",
    re.IGNORECASE,
)
WS_URL_VARIABLE = re.compile(
    r"""\b([A-Za-z_]\w*)\s*=\s*(?:new\s+URL\s*\(\s*)?[fr]?['"`]wss?://""", re.IGNORECASE
)


def read_json(path):
    def unique_keys(pairs):
        result = {}
        for key, value in pairs:
            if key in result:
                raise ValueError(f"duplicate JSON key {key!r}")
            result[key] = value
        return result

    def reject_constant(value):
        raise ValueError(f"{value} is not a JSON value")

    return json.loads(
        path.read_text(encoding="utf-8-sig"),
        object_pairs_hook=unique_keys,
        parse_constant=reject_constant,
    )


def check_contracts():
    contracts = sorted((ROOT / "docs/contracts").glob("*.json"))
    failures = [
        f"docs/contracts/{name}: missing frozen contract"
        for name in sorted(REQUIRED_CONTRACTS - {path.name for path in contracts})
    ]
    parsed = {}
    for path in contracts:
        label = path.relative_to(ROOT).as_posix()
        try:
            parsed[path.name] = read_json(path)
        except (OSError, ValueError) as error:
            failures.append(f"{label}: {error}")
        else:
            print(f"PASS {label} parses as JSON")

    sample = Path("assets/sample-pack/pack.json")
    try:
        pack = read_json(ROOT / sample)
    except (OSError, ValueError) as error:
        return [*failures, f"{sample.as_posix()}: {error}"]

    # Serialize decoded JSON so Unicode escapes cannot hide a named character.
    normalized = unicodedata.normalize("NFKC", json.dumps(pack, ensure_ascii=False))
    if match := PRIVATE_IP.search(normalized):
        failures.append(f"{sample.as_posix()}: restricted third-party term {match[0]!r}")
    else:
        print(f"PASS {sample.as_posix()} contains no restricted third-party terms")

    if "pack.schema.json" in parsed:
        schema = parsed["pack.schema.json"]
        try:
            Draft202012Validator.check_schema(schema)
        except SchemaError as error:
            failures.append(f"docs/contracts/pack.schema.json: {error.message}")
        else:
            errors = list(Draft202012Validator(schema).iter_errors(pack))
            for error in errors:
                failures.append(f"{sample.as_posix()} {error.json_path}: {error.message}")
            if not errors:
                print(f"PASS {sample.as_posix()} matches pack.schema.json")
    return failures


def python_findings(path, source):
    try:
        tree = ast.parse(source)
    except SyntaxError as error:
        return [(error.lineno, f"cannot parse Python: {error.msg}")]

    nodes = list(ast.walk(tree))
    imports = {}
    for node in nodes:
        if isinstance(node, ast.Import):
            for alias in node.names:
                root = alias.name.partition(".")[0]
                imports[alias.asname or root] = alias.name if alias.asname else root
        elif isinstance(node, ast.ImportFrom) and node.level == 0:
            for alias in node.names:
                imports[alias.asname or alias.name] = f"{node.module}.{alias.name}"

    def qualified_name(node):
        if isinstance(node, ast.Name):
            return imports.get(node.id, node.id)
        if isinstance(node, ast.Attribute):
            return f"{qualified_name(node.value)}.{node.attr}"
        return ""

    findings = []
    for node in nodes:
        modules = []
        if isinstance(node, ast.Import):
            modules = [alias.name for alias in node.names]
        elif isinstance(node, ast.ImportFrom) and node.level == 0:
            modules = [node.module or ""]
        elif isinstance(node, ast.Call):
            name = qualified_name(node.func)
            if name in {"os.system", "os.popen"} or name.startswith(
                ("asyncio.create_subprocess_", "asyncio.subprocess.create_subprocess_")
            ):
                findings.append((node.lineno, f"use backend/ai_runtime/proc.py instead of {name}"))
            if name in {"__import__", "builtins.__import__", "importlib.import_module"}:
                module = (
                    node.args[0]
                    if node.args
                    else next((arg.value for arg in node.keywords if arg.arg == "name"), None)
                )
                if isinstance(module, ast.Constant) and isinstance(module.value, str):
                    modules = [module.value]
        for name in {module.partition(".")[0] for module in modules}:
            if name == "smtplib":
                findings.append((node.lineno, "importing smtplib is forbidden"))
            elif name in IMPORT_ALLOWLIST and path != IMPORT_ALLOWLIST[name]:
                allowed = IMPORT_ALLOWLIST[name].as_posix()
                findings.append((node.lineno, f"only {allowed} may import {name}"))
        if (
            isinstance(node, ast.keyword)
            and node.arg == "shell"
            and not (isinstance(node.value, ast.Constant) and node.value.value is False)
        ):
            findings.append((node.lineno, "shell= must be the literal False"))
    return findings


def without_comments(source, suffix):
    pattern = COMMENT_PATTERNS.get(".py" if suffix == ".pyi" else suffix, DEFAULT_COMMENTS)
    return pattern.sub(
        lambda match: match[1] or re.sub(r"[^\n]", " ", match[0]),
        source,
    )


def source_findings(path, source):
    findings = python_findings(path, source) if path.suffix in {".py", ".pyi"} else []
    code = without_comments(source, path.suffix)
    for message, pattern in SOURCE_RULES.items():
        findings.extend(
            (code.count("\n", 0, match.start()) + 1, message) for match in pattern.finditer(code)
        )

    frontend = path.is_relative_to(FRONTEND)
    if frontend:
        exemptions = list(ALLOWLIST_ASSIGNMENT.finditer(code))
        for match in LOCALHOST_URL.finditer(code):
            position = match.start()
            if any(exemption.start() <= position < exemption.end() for exemption in exemptions):
                continue
            line_no = code.count("\n", 0, position) + 1
            findings.append((line_no, "use 127.0.0.1 in frontend API/WS client URLs"))
        for match in LOCALHOST_CLIENT_HOST.finditer(code):
            line_no = code.count("\n", 0, match.start()) + 1
            findings.append((line_no, "use 127.0.0.1 in frontend API/WS client URLs"))

    # A frontend query object can feed a WebSocket through later URL assignments.
    ws_variables = set(WS_URL_VARIABLE.findall(code))
    for query in WS_QUERY.finditer(code):
        start = max(code.rfind(";", 0, query.start()), code.rfind("\n\n", 0, query.start()))
        context = code[max(start + 1, query.start() - 180) : query.start()]
        receiver = re.search(r"\b(\w+)\.$", context)
        ws_variable = receiver and receiver[1] in ws_variables
        http_literal = re.search(r"https?://[^\s'\"`]*$", context, re.I)
        forward_query = frontend and query.group("params") and WS_CONSTRUCTOR.search(
            code, query.end()
        )
        if forward_query or ws_variable or (WS_TARGET.search(context) and not http_literal):
            line_no = code.count("\n", 0, query.start()) + 1
            findings.append((line_no, "WebSocket URL query credentials are forbidden"))
    return sorted(set(findings))


def production_files(directory, failures):
    def walk_error(error):
        failures.append(f"{directory.as_posix()}: {error}")

    for base, directories, names in os.walk(ROOT / directory, onerror=walk_error):
        directories[:] = sorted(
            name
            for name in directories
            if name not in EXCLUDED_DIRS
            and not name.startswith(".")
            and not (Path(base) / name).is_junction()
        )
        for name in sorted(names):
            path = Path(base) / name
            if (
                path.suffix in SOURCE_SUFFIXES
                and not path.is_symlink()
                and not (name.startswith("test_") or re.search(r"\.(?:test|spec)\.", name))
            ):
                yield path


def main():
    failures = check_contracts()
    skipped = scanned = 0
    for directory in PRODUCTION_ROOTS:
        if not (ROOT / directory).is_dir():
            print(f"SKIP {directory.as_posix()} (SKIPPED: production directory is absent)")
            skipped += 1
            continue
        before = len(failures)
        count = 0
        for path in production_files(directory, failures):
            count += 1
            relative = path.relative_to(ROOT)
            try:
                findings = source_findings(relative, path.read_text(encoding="utf-8-sig"))
            except (OSError, UnicodeError) as error:
                failures.append(f"{relative.as_posix()}: {error}")
                continue
            failures.extend(
                f"{relative.as_posix()}:{line}: {message}" for line, message in findings
            )
        scanned += count
        if len(failures) == before:
            print(f"PASS {directory.as_posix()} ({count} production source files)")
    for failure in failures:
        print(f"FAIL {failure}")
    status = "FAIL" if failures else "PASS"
    print(f"{status} summary: {len(failures)} failures, {skipped} skipped roots, {scanned} files")
    return int(bool(failures))


if __name__ == "__main__":
    raise SystemExit(main())
