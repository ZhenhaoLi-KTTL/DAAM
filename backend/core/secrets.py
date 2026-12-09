"""Store credentials separately from SQLite and runtime diagnostics."""

from hashlib import sha256
from secrets import token_bytes
from threading import Lock

from pydantic import SecretStr

from backend.config import Settings

_memory_passwords: dict[tuple[str, str], str] = {}
_master_key_lock = Lock()


class SecretsUnavailable(Exception):
    pass


class Secrets:
    account = "openai_compat_api_key"
    snapshot_account = "snapshot_master_key"

    def __init__(self, settings: Settings):
        self._memory = settings.keyring_backend == "memory"
        scope = sha256(str(settings.data_dir.resolve()).casefold().encode()).hexdigest()[:24]
        self._service = f"DAAM/{scope}"

    def _get(self, account: str) -> str | None:
        if self._memory:
            return _memory_passwords.get((self._service, account))
        try:
            import keyring

            return keyring.get_password(self._service, account)
        except Exception:
            raise SecretsUnavailable("Credential store unavailable") from None

    def _set(self, account: str, value: str | None) -> None:
        if self._memory:
            if value:
                _memory_passwords[self._service, account] = value
            else:
                _memory_passwords.pop((self._service, account), None)
            return
        try:
            import keyring

            if value:
                keyring.set_password(self._service, account, value)
            elif self._get(account) is not None:
                keyring.delete_password(self._service, account)
        except Exception:
            raise SecretsUnavailable("Credential store unavailable") from None

    def get(self) -> SecretStr | None:
        value = self._get(self.account)
        return SecretStr(value) if value else None

    def set(self, key: SecretStr | None) -> None:
        self._set(self.account, key.get_secret_value() if key else None)

    def snapshot_key(self, *, create: bool = False) -> bytes:
        with _master_key_lock:
            encoded = self._get(self.snapshot_account)
            if encoded is None:
                if not create:
                    raise ValueError("Snapshot master key is missing")
                key = token_bytes(32)
                self._set(self.snapshot_account, key.hex())
                return key
            try:
                key = bytes.fromhex(encoded)
                if len(key) == 32 and len(encoded) == 64:
                    return key
            except ValueError:
                pass
            raise SecretsUnavailable("Invalid stored snapshot master key")
