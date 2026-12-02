"""Local-only secret storage for provider API keys.

Keys never leave this machine: they are stored in the OS credential store via
`keyring`, not in the repo, not in the social backend's database. An env var
fallback exists purely for local dev/test convenience.
"""

from __future__ import annotations

import os

import keyring

_SERVICE = "xone-agent"


def get_api_key(provider: str) -> str | None:
    env_key = os.environ.get(f"XONE_{provider.upper()}_API_KEY")
    if env_key:
        return env_key
    try:
        return keyring.get_password(_SERVICE, provider)
    except keyring.errors.KeyringError:
        return None


def set_api_key(provider: str, api_key: str) -> None:
    keyring.set_password(_SERVICE, provider, api_key)


def clear_api_key(provider: str) -> None:
    try:
        keyring.delete_password(_SERVICE, provider)
    except keyring.errors.PasswordDeleteError:
        pass


def get_base_url(provider: str) -> str | None:
    env_url = os.environ.get(f"XONE_{provider.upper()}_BASE_URL")
    if env_url:
        return env_url.rstrip("/")
    try:
        saved = keyring.get_password(_SERVICE, f"{provider}:base_url")
        return saved.rstrip("/") if saved else None
    except keyring.errors.KeyringError:
        return None


def set_base_url(provider: str, base_url: str) -> None:
    cleaned = base_url.strip().rstrip("/")
    if not cleaned:
        try:
            keyring.delete_password(_SERVICE, f"{provider}:base_url")
        except keyring.errors.PasswordDeleteError:
            pass
        return
    keyring.set_password(_SERVICE, f"{provider}:base_url", cleaned)
