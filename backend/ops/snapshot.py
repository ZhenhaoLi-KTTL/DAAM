"""Export and merge the frozen M1 encrypted snapshot format."""

import json
import re
from base64 import b64decode, b64encode
from binascii import Error as Base64Error
from datetime import UTC, datetime
from functools import cache
from hashlib import sha256
from itertools import groupby
from pathlib import Path
from secrets import token_bytes
from uuid import uuid4

from cryptography.exceptions import InvalidTag
from cryptography.hazmat.primitives.ciphers.aead import AESGCM
from cryptography.hazmat.primitives.kdf.scrypt import Scrypt
from jsonschema import Draft202012Validator, FormatChecker
from pydantic import SecretStr

from backend.core.db import SYNC_TABLES, Database
from backend.core.secrets import Secrets
from backend.ops.files import local_directory, managed_path, safe_leaf, safe_local_name, staged_file
from backend.persona_memory.packs import REPO_ROOT

FORMAT = "daam.encrypted_snapshot.v1"
AAD_FORMAT = "daam:v1:<device_id>|<filename>|<schema_ver>"
SCRYPT_DEFAULTS = {"n": 16384, "r": 8, "p": 1}
MAX_ENVELOPE_BYTES = 128 * 1024 * 1024
PRIMARY_KEYS = {"shared_facts": "fact_key"}
format_checker = FormatChecker()


@format_checker.checks("date-time", raises=ValueError)
def _rfc3339(value: object) -> bool:
    if not isinstance(value, str):
        return True
    if not re.fullmatch(
        r"[0-9]{4}-[0-9]{2}-[0-9]{2}[Tt][0-9]{2}:[0-9]{2}:[0-9]{2}"
        r"(?:\.[0-9]+)?(?:[Zz]|[+-][0-9]{2}:[0-9]{2})",
        value,
    ):
        return False
    datetime.fromisoformat(value.upper())
    return True


@cache
def _validators():
    schema = json.loads((REPO_ROOT / "docs/contracts/snapshot.schema.json").read_bytes())
    return (
        Draft202012Validator(schema, format_checker=format_checker),
        Draft202012Validator(schema["$defs"]["SnapshotJsonlRecord"], format_checker=format_checker),
    )


class SnapshotVersionError(ValueError):
    pass


def _unique_object(pairs):
    obj = dict(pairs)
    if len(obj) != len(pairs):
        raise ValueError("Duplicate snapshot field")
    return obj


def _reject_constant(_value):
    raise ValueError("Non-JSON snapshot number")


def _parse_json(text: bytes):
    return json.loads(
        text.decode("utf-8"), object_pairs_hook=_unique_object, parse_constant=_reject_constant
    )


def _base64(data: bytes) -> str:
    return b64encode(data).decode("ascii")


def _decode_base64(value: str) -> bytes:
    try:
        decoded = b64decode(value, validate=True)
    except Base64Error:
        raise ValueError("Invalid snapshot base64") from None
    if _base64(decoded) != value:
        raise ValueError("Invalid snapshot base64")
    return decoded


def _aad(envelope: dict) -> bytes:
    return "daam:v1:{device_id}|{filename}|{schema_ver}".format_map(envelope).encode("ascii")


def _scrypt(metadata: dict, passphrase: SecretStr | None) -> bytes:
    if passphrase is None:
        raise ValueError("Snapshot requires a passphrase")
    n, r, p = (metadata[key] for key in ("n", "r", "p"))
    if (
        any(type(value) is not int for value in (n, r, p))
        or n & (n - 1)
        or n * r > 1_048_576
        or n * r * p > 2_097_152
    ):
        raise ValueError("Unsupported snapshot scrypt resource settings")
    salt = _decode_base64(metadata["salt_b64"])
    return Scrypt(salt=salt, length=32, n=n, r=r, p=p).derive(
        passphrase.get_secret_value().encode("utf-8")
    )


def _user_path(value: str) -> Path:
    path = Path(value)
    parts = path.parts[1:] if path.anchor else path.parts
    if (
        not parts
        or any(not safe_local_name(part) for part in parts)
        or path.anchor.startswith(("\\\\", "//"))
        or (path.anchor and not path.is_absolute())
    ):
        raise ValueError("Unsafe snapshot path")
    return path


class Snapshots:
    def __init__(self, database: Database, secrets: Secrets, data_dir: Path):
        self.database = database
        self.secrets = secrets
        self.data_dir = data_dir

    def export(self, key_mode: str, passphrase: SecretStr | None, output_path: str | None) -> dict:
        created_at = datetime.now(UTC).isoformat()
        directory = local_directory(self.data_dir, "exports")
        requested = _user_path(output_path) if output_path else Path(f"daam-{uuid4().hex}.json")
        if requested.parent not in (Path("."), directory):
            raise ValueError("Snapshot output must be directly under exports")
        path = managed_path(directory, requested.name)
        if path.exists():
            raise ValueError("Snapshot output already exists")

        if key_mode == "passphrase":
            metadata = {
                "method": "scrypt",
                "salt_b64": _base64(token_bytes(16)),
                **SCRYPT_DEFAULTS,
            }
            key = _scrypt(metadata, passphrase)
        else:
            metadata = {"method": "master_key"}
            key = self.secrets.snapshot_key(create=True)

        lines = bytearray()
        table_counts = {}
        nonce = token_bytes(12)
        record_validator = _validators()[1]
        with self.database.read(snapshot=True) as connection:
            schema_ver = connection.execute("PRAGMA user_version").fetchone()[0]
            for table in SYNC_TABLES:
                primary_key = PRIMARY_KEYS.get(table, "id")
                cursor = connection.execute(f"SELECT * FROM {table} ORDER BY {primary_key}")
                columns = [column[0] for column in cursor.description]
                count = 0
                for values in cursor:
                    row = dict(zip(columns, values))
                    record = {
                        "table": table,
                        "id": row[primary_key],
                        **{key: row[key] for key in ("updated_hlc", "device_id", "deleted_at")},
                        "row": row,
                    }
                    if not record_validator.is_valid(record):
                        raise ValueError("Database contains invalid snapshot record metadata")
                    lines.extend(json.dumps(record, allow_nan=False, ensure_ascii=False).encode())
                    lines.extend(b"\n")
                    if len(lines) > MAX_ENVELOPE_BYTES * 3 // 4 - 4096:
                        raise ValueError("Snapshot exceeds M1 size limit")
                    count += 1
                table_counts[table] = count

        envelope = {
            "format": FORMAT,
            "schema_ver": schema_ver,
            "device_id": self.database.device_id,
            "filename": path.name,
            "created_at": created_at,
            "cipher": "AES-256-GCM",
            "key_derivation": metadata,
            "aad_format": AAD_FORMAT,
            "nonce_b64": _base64(nonce),
        }
        envelope["ciphertext_b64"] = _base64(AESGCM(key).encrypt(nonce, lines, _aad(envelope)))
        payload = json.dumps(envelope, indent=2).encode()
        with staged_file(path) as staging:
            staging.write_bytes(payload)
        return {
            "path": str(path),
            "filename": path.name,
            "sha256": sha256(payload).hexdigest(),
            "schema_ver": schema_ver,
            "key_mode": key_mode,
            "table_counts": table_counts,
            "created_at": created_at,
        }

    def import_file(self, input_path: str, passphrase: SecretStr | None, dry_run: bool) -> dict:
        path = _user_path(input_path)
        if not path.is_absolute():
            if path.parent != Path("."):
                raise ValueError("Relative snapshot input must be a filename under exports")
            path = managed_path(self.data_dir / "exports", path.name)
        if (
            any(part.is_symlink() or part.is_junction() for part in (*reversed(path.parents), path))
            or not path.is_file()
        ):
            raise ValueError("Snapshot input must be a regular local file")
        with path.open("rb") as source:
            payload = source.read(MAX_ENVELOPE_BYTES + 1)
        if len(payload) > MAX_ENVELOPE_BYTES:
            raise ValueError("Snapshot exceeds M1 size limit")
        envelope = _parse_json(payload)
        version = envelope.get("schema_ver") if isinstance(envelope, dict) else None
        if type(version) is int and version > self.database.user_version():
            raise SnapshotVersionError("schema_version_too_new")
        envelope_validator, record_validator = _validators()
        if (
            type(version) is not int
            or not envelope_validator.is_valid(envelope)
            or not safe_leaf(envelope["filename"])
        ):
            raise ValueError("Invalid snapshot envelope")
        metadata = envelope["key_derivation"]
        key = (
            self.secrets.snapshot_key()
            if metadata["method"] == "master_key"
            else _scrypt(metadata, passphrase)
        )
        try:
            plaintext = AESGCM(key).decrypt(
                _decode_base64(envelope["nonce_b64"]),
                _decode_base64(envelope["ciphertext_b64"]),
                _aad(envelope),
            )
        except InvalidTag:
            raise ValueError("Snapshot authentication failed") from None

        records = []
        seen = set()
        for line in plaintext.splitlines():
            record = _parse_json(line)
            if not record_validator.is_valid(record) or record["table"] not in SYNC_TABLES:
                raise ValueError("Invalid or unsupported snapshot record")
            identity = (record["table"], record["id"])
            if identity in seen:
                raise ValueError("Duplicate snapshot record")
            seen.add(identity)
            records.append(record)
        return {"schema_ver": version, "dry_run": dry_run, **self._merge(records, dry_run)}

    def _merge(self, records: list[dict], dry_run: bool) -> dict:
        applied = dict.fromkeys(SYNC_TABLES, 0)
        skipped = dict.fromkeys(SYNC_TABLES, 0)
        observed = ""
        records.sort(key=lambda record: SYNC_TABLES.index(record["table"]))
        with self.database.snapshot_merge(dry_run=dry_run) as connection:
            for table, table_records in groupby(records, key=lambda record: record["table"]):
                primary_key = PRIMARY_KEYS.get(table, "id")
                columns = {
                    name: (kind, bool(required), default is not None)
                    for _, name, kind, required, default, _ in connection.execute(
                        f"PRAGMA table_info({table})"
                    )
                }
                for record in table_records:
                    row = self._row(record, primary_key, columns)
                    current = connection.execute(
                        f"SELECT updated_hlc, device_id FROM {table} WHERE {primary_key} = ?",
                        (record["id"],),
                    ).fetchone()
                    stamp = (record["updated_hlc"], record["device_id"])
                    if current is not None and current >= stamp:
                        skipped[table] += 1
                        continue
                    names = ", ".join(row)
                    values = ", ".join("?" for _ in row)
                    updates = ", ".join(
                        f"{column} = excluded.{column}"
                        for column in columns
                        if column != primary_key
                    )
                    connection.execute(
                        f"INSERT INTO {table} ({names}) VALUES ({values}) "
                        f"ON CONFLICT({primary_key}) DO UPDATE SET {updates}",
                        tuple(row.values()),
                    )
                    applied[table] += 1
                    observed = max(observed, stamp[0])
            if observed and not dry_run:
                self.database.next_hlc(connection, observed=observed)
        return {
            "applied_counts": applied,
            "skipped_older_counts": skipped,
            "total_records": len(records),
        }

    @staticmethod
    def _row(record: dict, primary_key: str, columns: dict) -> dict:
        row = record["row"]
        metadata = {
            primary_key: record["id"],
            **{key: record[key] for key in ("updated_hlc", "device_id", "deleted_at")},
        }
        if any(key in row and row[key] != value for key, value in metadata.items()):
            raise ValueError("Snapshot row does not match record metadata")
        row.update(metadata)
        if row.keys() - columns.keys():
            raise ValueError("Unexpected snapshot row columns")
        for column, (kind, required, has_default) in columns.items():
            value = row.get(column)
            if value is None:
                valid = not required or (column not in row and has_default)
            elif kind == "TEXT":
                valid = isinstance(value, str)
            else:
                valid = type(value) is int and -(2**63) <= value < 2**63
            if not valid:
                raise ValueError("Invalid snapshot row column value")
        return row
