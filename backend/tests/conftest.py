import pytest

from backend.config import Settings
from backend.core.db import Database
from scripts._probe_process import isolated_workspace


@pytest.fixture
def settings(monkeypatch):
    with isolated_workspace() as workspace:
        monkeypatch.setenv("DAAM_DATA_DIR", str(workspace / "data"))
        monkeypatch.setenv("DAAM_KEYRING_BACKEND", "memory")
        monkeypatch.setenv("DAAM_DEV_PORT", "0")
        monkeypatch.setenv("DAAM_VITE_PORT", "5173")
        monkeypatch.setenv("DAAM_DEV_MODE", "1")
        monkeypatch.setenv("DAAM_AUTH_TOKEN", "ab" * 32)
        monkeypatch.delenv("DAAM_LLM_MODE", raising=False)
        monkeypatch.delenv("DAAM_RUNTIME_DAILY_CAP", raising=False)
        monkeypatch.delenv("DAAM_SAFE_MODE", raising=False)
        yield Settings.from_env()


@pytest.fixture
def database(settings):
    database = Database(settings.data_dir / "daam.db")
    database.initialize()
    return database
