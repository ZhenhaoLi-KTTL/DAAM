"""Discover strictly validated local character packs and their image assets."""

import json
import re
from dataclasses import dataclass
from math import isfinite
from pathlib import Path, PureWindowsPath
from typing import Literal

import yaml
from jsonschema import Draft202012Validator

REPO_ROOT = Path(__file__).resolve().parents[2]
PACK_ID_PATTERN = r"^[a-z0-9][a-z0-9_-]{1,63}$"
SAFE_PATH = re.compile(r"(?!/)(?!.*\.\.)[A-Za-z0-9._/-]+")
IMAGE_TYPES = {
    ".png": "image/png",
    ".webp": "image/webp",
    ".svg": "image/svg+xml",
    ".gif": "image/gif",
}


def _linked(path: Path) -> bool:
    return path.is_symlink() or path.is_junction()


def pack_file(root: Path, relative: str) -> Path:
    parts = relative.split("/")
    if not SAFE_PATH.fullmatch(relative) or any(
        not part or part.endswith(".") or PureWindowsPath(part).is_reserved() for part in parts
    ):
        raise ValueError("Invalid character pack path")
    path = root
    if root.resolve() != root:
        raise ValueError("Character pack directory no longer resolves to its original path")
    for part in parts:
        path /= part
        if _linked(path):
            raise ValueError("Character pack paths cannot use links or junctions")
    if not path.resolve().is_relative_to(root):
        raise ValueError("Character pack path escapes the pack directory")
    if not path.is_file():
        raise FileNotFoundError(relative)
    return path


@dataclass(frozen=True)
class CharacterPack:
    id: str
    source: Literal["sample", "user"]
    root: Path
    manifest: dict | None = None
    templates: dict | None = None
    validation_error: str | None = None
    persona: dict | None = None

    def summary(self, active_pack_id: str) -> dict:
        return {
            "id": self.id,
            "source": self.source,
            "is_sample": self.source == "sample",
            "is_active": self.manifest is not None and self.id == active_pack_id,
            "valid": self.manifest is not None,
            "validation_error": self.validation_error,
            "manifest": self.manifest,
        }


def _validate(validator: Draft202012Validator, data, name: str) -> None:
    if error := next(validator.iter_errors(data), None):
        raise ValueError(f"{name} fails schema validation at {error.json_path} ({error.validator})")


def _read_manifest(path: Path) -> dict:
    def unique_object(pairs):
        obj = dict(pairs)
        if len(obj) != len(pairs):
            raise ValueError("pack.json contains a duplicate key")
        return obj

    def reject_constant(_):
        raise ValueError("pack.json contains a non-JSON number")

    def finite_float(text):
        value = float(text)
        if not isfinite(value):
            reject_constant(text)
        return value

    try:
        return json.loads(
            path.read_text(encoding="utf-8-sig"),
            object_pairs_hook=unique_object,
            parse_constant=reject_constant,
            parse_float=finite_float,
        )
    except json.JSONDecodeError as error:
        raise ValueError(f"Invalid pack.json syntax on line {error.lineno}") from error


def _companion(
    root: Path, declared: dict, kind: str, validator: Draft202012Validator
) -> dict | None:
    relative = declared.get(kind, f"{kind}.yaml")
    if relative is None:
        return None
    try:
        path = pack_file(root, relative)
    except FileNotFoundError:
        if kind not in declared:
            return None
        raise
    try:
        data = yaml.safe_load(path.read_text(encoding="utf-8-sig"))
    except yaml.YAMLError as error:
        raise ValueError(f"Invalid {kind} YAML syntax") from error
    _validate(validator, data, f"{kind} YAML")
    if data["kind"] != kind:
        raise ValueError(f"{kind} YAML has an unexpected kind")
    return data


def discover_packs(repo_root: Path = REPO_ROOT) -> list[CharacterPack]:
    repo_root = repo_root.resolve()
    contracts = REPO_ROOT / "docs/contracts"
    manifest_validator, yaml_validator = (
        Draft202012Validator(json.loads((contracts / name).read_text(encoding="utf-8-sig")))
        for name in ("pack.schema.json", "pack_yaml.schema.json")
    )
    user_root = repo_root / "user_data/characters"
    roots = [(repo_root / "assets/sample-pack", "sample")]
    if user_root.is_dir() and user_root.resolve().is_relative_to(repo_root):
        roots.extend((p, "user") for p in sorted(user_root.iterdir()) if p.is_dir())

    packs = []
    valid_ids = set()
    for root, source in roots:
        pack_id = root.name
        try:
            manifest = _read_manifest(pack_file(root, "pack.json"))
            _validate(manifest_validator, manifest, "pack.json")
            pack_id = manifest["id"]
            if not re.fullmatch(PACK_ID_PATTERN, pack_id):
                raise ValueError("Invalid character pack id")
            if pack_id in valid_ids:
                pack_id = root.name
                raise ValueError(f"Duplicate character pack id: {manifest['id']}")
            files = manifest.get("files", {})
            for asset in manifest["avatar"]["fsm_states"].values():
                if asset["asset"] is not None:
                    pack_file(root, asset["asset"])
            for field in ("voice", "theme"):
                if files.get(field) is not None:
                    pack_file(root, files[field])
            persona = _companion(root, files, "persona", yaml_validator)
            if persona and persona["character_id"] != pack_id:
                raise ValueError("persona YAML character_id does not match pack.json")
            templates = _companion(root, files, "templates", yaml_validator)
        except FileNotFoundError as error:
            packs.append(
                CharacterPack(pack_id, source, root, validation_error=f"Missing pack file: {error}")
            )
        except (OSError, UnicodeError):
            packs.append(
                CharacterPack(pack_id, source, root, validation_error="Unreadable pack file")
            )
        except (ValueError, RecursionError) as error:
            packs.append(CharacterPack(pack_id, source, root, validation_error=str(error)))
        else:
            valid_ids.add(pack_id)
            packs.append(CharacterPack(pack_id, source, root, manifest, templates, persona=persona))
    return packs
