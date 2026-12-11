"""Check the M0 frozen contracts and production source red lines."""

import ast
import json
import os
import re
import unicodedata
from pathlib import Path
from urllib.parse import urlsplit

from jsonschema import Draft202012Validator
from jsonschema.exceptions import SchemaError

ROOT = Path(__file__).resolve().parents[1]
FRONTEND = Path("apps/desktop/src")
TAURI = Path("apps/desktop/src-tauri")
SAMPLE_PACK = Path("assets/sample-pack")
PRODUCTION_ROOTS = (Path("backend"), FRONTEND, TAURI)
SOURCE_SUFFIXES = {".py", ".pyi", ".rs", ".sql", ".ts", ".tsx", ".js", ".jsx", ".mjs", ".cjs"}
PRIVATE_TEXT_SUFFIXES = SOURCE_SUFFIXES | {
    ".css",
    ".csv",
    ".html",
    ".ini",
    ".json",
    ".jsonl",
    ".lock",
    ".md",
    ".svg",
    ".toml",
    ".txt",
    ".xml",
    ".yaml",
    ".yml",
}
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
LOCALHOST_URL = re.compile(r"""//localhost(?=[:/?#'"`\s]|$)""", re.IGNORECASE)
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
    rf"""|(?:URLSearchParams|(?:searchParams|query_params)\s*\.\s*(?:set|append))"""
    rf"""\s*\(\s*['"]?{QUERY_KEY}\b['"]?"""
    rf"""|(?P<params>URLSearchParams\s*\(\s*\{{\s*(?:[^{{}}]*?,\s*)?"""
    rf"""['"]?{QUERY_KEY}['"]?\s*(?=[:,}}]))""",
    re.IGNORECASE,
)
WS_URL_VARIABLE = re.compile(
    r"""\b([A-Za-z_]\w*)\s*=\s*(?:new\s+URL\s*\(\s*)?[fr]?['"`]wss?://""", re.IGNORECASE
)
JS_STRING = rf"(?:{DOUBLE}|{LINE_SINGLE}|{TEMPLATE})"
JS_LITERAL = re.compile(JS_STRING)
JS_CONCAT = re.compile(rf"{JS_STRING}(?:\s*\+\s*{JS_STRING})+")
URL_INITIALIZER = re.compile(r"\b(\w+)\s*=\s*new\s+URL\s*\(\s*([^;\n)]+)")
WS_ARGUMENT = re.compile(r"\bnew\s+WebSocket\s*\(\s*(\w+)\s*(?=[.,)])")
PARAMS_RECEIVER = re.compile(r"\b(\w+)\s*\.\s*$")
HOST_ASSIGNMENT = re.compile(r"""\b(\w+)\s*=\s*['"`]localhost['"`]""", re.IGNORECASE)
HOST_REFERENCE = re.compile(r"""//(?:\$\{\s*(\w+)\s*\}|['"`]\s*\+\s*(\w+)\b)""")
UNICODE_ESCAPE = re.compile(r"\\u([0-9a-fA-F]{4})")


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

    sample = SAMPLE_PACK / "pack.json"
    try:
        pack = read_json(ROOT / sample)
    except (OSError, ValueError) as error:
        return [*failures, f"{sample.as_posix()}: {error}"]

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


def tauri_findings(path, data):
    if not isinstance(data, (dict, list)):
        return ["expected a Tauri config or capability object"]
    findings = []
    if path.name == "tauri.conf.json":
        try:
            url = urlsplit(data["build"]["devUrl"])
            valid_dev_url = (
                url.scheme in {"http", "https"}
                and url.hostname == "127.0.0.1"
                and url.username is None
                and url.port != 0
            )
        except (KeyError, TypeError, ValueError, AttributeError):
            valid_dev_url = False
        if not valid_dev_url:
            findings.append("build.devUrl must use the 127.0.0.1 HTTP(S) host")
        capabilities = (
            data.get("app", {}).get("security", {}).get("capabilities", [])
            if isinstance(data, dict)
            else []
        )
    elif isinstance(data, list):
        capabilities = data
    else:
        capabilities = data.get("capabilities", [data])
    for capability in capabilities:
        if not isinstance(capability, dict):
            continue  # tauri.conf.json can reference a file capability by identifier.
        permissions = [
            item.get("identifier") if isinstance(item, dict) else item
            for item in capability.get("permissions", [])
        ]
        if any(
            isinstance(item, str) and item.split(":")[-1] == "allow-start-dragging"
            for item in permissions
        ) and (
            capability.get("windows") != ["pet_window"]
            or capability.get("webviews")
            or capability.get("remote")
        ):
            findings.append("allow-start-dragging must be scoped to pet_window only")
    return findings


def check_tauri():
    if not (ROOT / TAURI).is_dir():
        return []
    paths = [
        ROOT / TAURI / "tauri.conf.json",
        *sorted((ROOT / TAURI / "capabilities").glob("*.json")),
    ]
    failures = []
    for path in paths:
        label = path.relative_to(ROOT).as_posix()
        try:
            failures.extend(
                f"{label}: {message}" for message in tauri_findings(path, read_json(path))
            )
        except (OSError, ValueError, TypeError, AttributeError) as error:
            failures.append(f"{label}: {error}")
    if not failures:
        print(f"PASS Tauri devUrl and capabilities ({len(paths)} config files)")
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
            if name in {"os.system", "os.popen", "os.startfile"} or name.startswith(
                (
                    "os.spawn",
                    "os.exec",
                    "asyncio.create_subprocess_",
                    "asyncio.subprocess.create_subprocess_",
                )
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


def fold_js_literals(code):
    def join(match):
        raw = match[0]
        pieces = JS_LITERAL.findall(raw)
        folded = "".join(piece[1:-1] for piece in pieces)
        return (
            pieces[0][0] + folded + pieces[-1][-1] + "\n" * (raw.count("\n") - folded.count("\n"))
        )

    return JS_CONCAT.sub(join, code)


def private_findings(source):
    for line_no, line in enumerate(source.splitlines(), 1):
        decoded = UNICODE_ESCAPE.sub(lambda match: chr(int(match[1], 16)), line)
        if match := PRIVATE_IP.search(unicodedata.normalize("NFKC", decoded)):
            yield line_no, f"restricted third-party term {match[0]!r}"


def source_findings(path, source):
    findings = python_findings(path, source) if path.suffix in {".py", ".pyi"} else []
    findings.extend(private_findings(source))
    code = without_comments(source, path.suffix)
    for message, pattern in SOURCE_RULES.items():
        findings.extend(
            (code.count("\n", 0, match.start()) + 1, message) for match in pattern.finditer(code)
        )

    frontend = path.is_relative_to(FRONTEND)
    if frontend:
        code = fold_js_literals(code)
        exemptions = list(ALLOWLIST_ASSIGNMENT.finditer(code))
        hosts = set(HOST_ASSIGNMENT.findall(code))
        localhost_refs = (
            match for match in HOST_REFERENCE.finditer(code) if (match[1] or match[2]) in hosts
        )
        host_matches = (
            *LOCALHOST_URL.finditer(code),
            *LOCALHOST_CLIENT_HOST.finditer(code),
            *localhost_refs,
        )
        for match in host_matches:
            position = match.start()
            if any(exemption.start() <= position < exemption.end() for exemption in exemptions):
                continue
            line_no = code.count("\n", 0, position) + 1
            findings.append((line_no, "use 127.0.0.1 in frontend API/WS client URLs"))

    # A frontend query object can feed a WebSocket through later URL assignments.
    ws_variables = set(WS_URL_VARIABLE.findall(code))
    if frontend:
        ws_variables.update(WS_ARGUMENT.findall(code))
        ws_variables.update(
            match[1] for match in URL_INITIALIZER.finditer(code) if WS_TARGET.search(match[2])
        )
    for query in WS_QUERY.finditer(code):
        start = max(code.rfind(";", 0, query.start()), code.rfind("\n\n", 0, query.start()))
        context = code[max(start + 1, query.start() - 180) : query.start()]
        receiver = PARAMS_RECEIVER.search(context)
        ws_variable = receiver and receiver[1] in ws_variables
        http_literal = re.search(r"https?://[^\s'\"`]*$", context, re.I)
        forward_query = (
            frontend and query.group("params") and WS_CONSTRUCTOR.search(code, query.end())
        )
        if forward_query or ws_variable or (WS_TARGET.search(context) and not http_literal):
            line_no = code.count("\n", 0, query.start()) + 1
            findings.append((line_no, "WebSocket URL query credentials are forbidden"))
    return sorted(set(findings))


def scan_files(directory, failures):
    def walk_error(error):
        failures.append(f"{directory.as_posix()}: {error}")

    for base, directories, names in os.walk(ROOT / directory, onerror=walk_error):
        directories[:] = sorted(
            name
            for name in directories
            if name not in EXCLUDED_DIRS
            and not name.startswith(".")
            and not (Path(base) / name).is_symlink()
            and not (Path(base) / name).is_junction()
        )
        for name in sorted(names):
            path = Path(base) / name
            if (
                (
                    directory == SAMPLE_PACK
                    or (
                        path.suffix.lower() in PRIVATE_TEXT_SUFFIXES
                        and not (name.startswith("test_") or re.search(r"\.(?:test|spec)\.", name))
                    )
                )
                and not path.is_symlink()
                and not path.is_junction()
            ):
                yield path


def main():
    failures = [*check_contracts(), *check_tauri()]
    skipped = scanned = 0
    for directory in (*PRODUCTION_ROOTS, SAMPLE_PACK):
        if not (ROOT / directory).is_dir():
            print(f"SKIP {directory.as_posix()} (directory is absent)")
            skipped += 1
            continue
        before = len(failures)
        count = 0
        for path in scan_files(directory, failures):
            count += 1
            relative = path.relative_to(ROOT)
            failures.extend(
                f"{relative.as_posix()}: {message} in path"
                for _, message in private_findings(relative.relative_to(directory).as_posix())
            )
            suffix = path.suffix.lower()
            if suffix not in PRIVATE_TEXT_SUFFIXES:
                continue
            try:
                content = path.read_text(encoding="utf-8-sig")
            except (OSError, UnicodeError) as error:
                failures.append(f"{relative.as_posix()}: {error}")
                continue
            findings = (
                source_findings(relative, content)
                if directory != SAMPLE_PACK and suffix in SOURCE_SUFFIXES
                else private_findings(content)
            )
            failures.extend(
                f"{relative.as_posix()}:{line}: {message}" for line, message in findings
            )
        scanned += count
        if len(failures) == before:
            print(f"PASS {directory.as_posix()} ({count} files)")
    for failure in failures:
        print(f"FAIL {failure}")
    status = "FAIL" if failures else "PASS"
    print(f"{status} summary: {len(failures)} failures, {skipped} skipped roots, {scanned} files")
    return int(bool(failures))


if __name__ == "__main__":
    raise SystemExit(main())
