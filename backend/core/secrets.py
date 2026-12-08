"""Store the fallback credential separately from SQLite and runtime diagnostics."""

from hashlib import sha256

from pydantic import SecretStr

from backend.config import Settings


class SecretsUnavailable(Exception):
    pass


class Secrets:
    account = "openai_compat_api_key"

    def __init__(self, settings: Settings):
        self._memory = settings.keyring_backend == "memory"
        self._key: SecretStr | None = None
        scope = sha256(str(settings.data_dir).casefold().encode()).hexdigest()[:24]
        self._service = f"DAAM/{scope}"

    def get(self) -> SecretStr | None:
        if self._memory:
            return self._key
        import keyring

        try:
            value = keyring.get_password(self._service, self.account)
        except Exception:
            raise SecretsUnavailable("Credential store unavailable") from None
        return SecretStr(value) if value else None

    def set(self, key: SecretStr | None) -> None:
        if self._memory:
            self._key = key or None
            return
        import keyring

        try:
            if key:
                keyring.set_password(self._service, self.account, key.get_secret_value())
            elif self.get() is not None:
                keyring.delete_password(self._service, self.account)
        except Exception:
            raise SecretsUnavailable("Credential store unavailable") from None
