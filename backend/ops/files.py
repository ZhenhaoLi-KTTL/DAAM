"""Keep runtime-generated files within managed data directories."""

import os
import re
from collections.abc import Iterator
from contextlib import contextmanager
from pathlib import Path, PureWindowsPath
from tempfile import NamedTemporaryFile

SAFE_LEAF = re.compile(r"(?!.*\.\.)[A-Za-z0-9._-]{1,255}")


def safe_local_name(name: str) -> bool:
    return bool(name) and not (
        re.search(r'[<>:"/\\|?*\x00-\x1f]', name)
        or name.endswith((".", " "))
        or PureWindowsPath(name).is_reserved()
    )


def safe_leaf(name: str) -> bool:
    return bool(SAFE_LEAF.fullmatch(name)) and safe_local_name(name)


def local_directory(data_dir: Path, name: str) -> Path:
    directory = data_dir / name
    if (
        data_dir.resolve() != data_dir
        or directory.resolve() != directory
        or directory.is_junction()
    ):
        raise ValueError("DAAM data directory is redirected")
    directory.mkdir(exist_ok=True)
    return directory


def managed_path(directory: Path, name: str) -> Path:
    if not safe_leaf(name):
        raise ValueError("Invalid DAAM filename")
    path = directory / name
    if path.resolve() != path or path.is_symlink() or path.is_junction():
        raise ValueError("DAAM file path is redirected")
    return path


@contextmanager
def staged_file(path: Path) -> Iterator[Path]:
    """Publish a complete file using an atomic operation that cannot overwrite."""
    with NamedTemporaryFile(dir=path.parent, prefix=".daam-", suffix=".tmp", delete=False) as temp:
        staging = Path(temp.name)
    try:
        yield staging
        if os.name == "nt":
            staging.rename(path)
        else:
            os.link(staging, path)
    finally:
        staging.unlink(missing_ok=True)
