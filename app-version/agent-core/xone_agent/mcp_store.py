"""Per-user MCP server configuration store (local JSON under XONE_DATA_DIR).

Each XMANDE user has their own `mcp_servers_<uID>.json` so one user's connectors
and tokens are never visible to another user on the same machine.

Secret values — stdio env vars and HTTP headers such as bearer tokens — are
never written into that JSON file. Only the key *names* are persisted there;
the actual values live in the OS credential store via `keyring`, the same
mechanism `config.py` uses for LLM provider API keys.
"""

from __future__ import annotations

import json
from dataclasses import dataclass, field
from pathlib import Path
from typing import Any, Literal

import keyring
import keyring.errors

from .paths import data_dir, slugify, user_scope

TransportKind = Literal["stdio", "http"]

_KEYRING_SERVICE = "xone-mcp-connectors"


def slugify_server_id(raw: str) -> str:
    return slugify(raw, fallback="server")


def _secret_name(user_id: int, server_id: str, kind: str, key: str) -> str:
    return f"u{user_id}:{server_id}:{kind}:{key}"


def _set_secret(user_id: int, server_id: str, kind: str, key: str, value: str) -> None:
    keyring.set_password(_KEYRING_SERVICE, _secret_name(user_id, server_id, kind, key), value)


def _get_secret(user_id: int, server_id: str, kind: str, key: str) -> str:
    try:
        return keyring.get_password(_KEYRING_SERVICE, _secret_name(user_id, server_id, kind, key)) or ""
    except keyring.errors.KeyringError:
        return ""


def _delete_secret(user_id: int, server_id: str, kind: str, key: str) -> None:
    try:
        keyring.delete_password(_KEYRING_SERVICE, _secret_name(user_id, server_id, kind, key))
    except keyring.errors.KeyringError:
        pass


def _sync_secrets(user_id: int, server_id: str, kind: str, old_keys: set[str], new_values: dict[str, str]) -> None:
    """Make the keyring match `new_values`: drop keys that were removed, (re)write the rest."""
    for key in old_keys - new_values.keys():
        _delete_secret(user_id, server_id, kind, key)
    for key, value in new_values.items():
        _set_secret(user_id, server_id, kind, key, value)


@dataclass
class McpServerConfig:
    id: str
    name: str
    transport: TransportKind = "stdio"
    enabled: bool = True
    # stdio fields
    command: str = ""
    args: list[str] = field(default_factory=list)
    env: dict[str, str] = field(default_factory=dict)
    # http (Streamable HTTP / SSE) fields
    url: str = ""
    headers: dict[str, str] = field(default_factory=dict)

    def to_public_dict(self) -> dict[str, Any]:
        """Serialize for UI responses and for the on-disk JSON file alike:
        secret values are never included, only the key names stay visible."""
        return {
            "id": self.id,
            "name": self.name,
            "transport": self.transport,
            "enabled": self.enabled,
            "command": self.command,
            "args": list(self.args),
            "env_keys": sorted(self.env.keys()),
            "url": self.url,
            "header_keys": sorted(self.headers.keys()),
        }

    @classmethod
    def from_dict(cls, raw: dict[str, Any], *, user_id: int) -> McpServerConfig:
        transport = "http" if raw.get("transport") == "http" else "stdio"
        raw_args = raw.get("args")
        args = [str(a) for a in raw_args] if isinstance(raw_args, list) else []
        name = str(raw.get("name") or raw.get("id") or "MCP Server").strip()
        sid = slugify_server_id(str(raw.get("id") or name))

        # Legacy files written before secrets moved to the keyring still carry
        # raw "env"/"headers" dicts; migrate those values into the keyring on
        # first load instead of ever writing them back out in plaintext.
        legacy_env = raw.get("env")
        legacy_headers = raw.get("headers")

        env: dict[str, str] = {}
        if isinstance(legacy_env, dict):
            for k, v in legacy_env.items():
                k, v = str(k), str(v)
                _set_secret(user_id, sid, "env", k, v)
                env[k] = v
        else:
            raw_env_keys = raw.get("env_keys")
            for k in (raw_env_keys if isinstance(raw_env_keys, list) else []):
                env[str(k)] = _get_secret(user_id, sid, "env", str(k))

        headers: dict[str, str] = {}
        if isinstance(legacy_headers, dict):
            for k, v in legacy_headers.items():
                k, v = str(k), str(v)
                _set_secret(user_id, sid, "header", k, v)
                headers[k] = v
        else:
            raw_header_keys = raw.get("header_keys")
            for k in (raw_header_keys if isinstance(raw_header_keys, list) else []):
                headers[str(k)] = _get_secret(user_id, sid, "header", str(k))

        return cls(
            id=sid,
            name=name,
            transport=transport,
            enabled=bool(raw.get("enabled", True)),
            command=str(raw.get("command") or "").strip(),
            args=args,
            env=env,
            url=str(raw.get("url") or "").strip(),
            headers=headers,
        )


def _store_path(user_id: int | None) -> Path:
    return data_dir() / f"mcp_servers_{user_scope(user_id)}.json"


def _load_raw(user_id: int | None) -> list[McpServerConfig]:
    path = _store_path(user_id)  # raises if user_id is None, before we rely on it being an int below
    uid = int(user_id)  # type: ignore[arg-type]
    if not path.exists():
        return []
    try:
        data = json.loads(path.read_text(encoding="utf-8"))
    except (OSError, ValueError):
        return []
    if not isinstance(data, list):
        return []
    raw_items = [item for item in data if isinstance(item, dict)]
    items = [McpServerConfig.from_dict(item, user_id=uid) for item in raw_items]
    if any("env" in item or "headers" in item for item in raw_items):
        # At least one entry was in the pre-keyring plaintext format; its secrets
        # are now migrated into the keyring, so rewrite the file clean.
        _save_raw(user_id, items)
    return items


def _save_raw(user_id: int | None, items: list[McpServerConfig]) -> None:
    path = _store_path(user_id)
    path.write_text(json.dumps([i.to_public_dict() for i in items], indent=2), encoding="utf-8")


def list_servers(user_id: int | None) -> list[McpServerConfig]:
    return _load_raw(user_id)


def get_server(user_id: int | None, server_id: str) -> McpServerConfig | None:
    for item in _load_raw(user_id):
        if item.id == server_id:
            return item
    return None


def upsert_server(user_id: int | None, cfg: McpServerConfig) -> McpServerConfig:
    items = _load_raw(user_id)  # raises if user_id is None, before we rely on it being an int below
    uid = int(user_id)  # type: ignore[arg-type]
    for idx, existing in enumerate(items):
        if existing.id == cfg.id:
            # Preserve existing secrets if the update omits env/headers explicitly.
            if not cfg.env and existing.env and cfg.transport == "stdio":
                cfg.env = dict(existing.env)
            if not cfg.headers and existing.headers and cfg.transport == "http":
                cfg.headers = dict(existing.headers)
            _sync_secrets(uid, cfg.id, "env", set(existing.env), cfg.env)
            _sync_secrets(uid, cfg.id, "header", set(existing.headers), cfg.headers)
            items[idx] = cfg
            _save_raw(user_id, items)
            return cfg
    _sync_secrets(uid, cfg.id, "env", set(), cfg.env)
    _sync_secrets(uid, cfg.id, "header", set(), cfg.headers)
    items.append(cfg)
    _save_raw(user_id, items)
    return cfg


def set_server_enabled(user_id: int | None, server_id: str, enabled: bool) -> McpServerConfig | None:
    items = _load_raw(user_id)
    for item in items:
        if item.id == server_id:
            item.enabled = enabled
            _save_raw(user_id, items)
            return item
    return None


def delete_server(user_id: int | None, server_id: str) -> bool:
    items = _load_raw(user_id)  # raises if user_id is None, before we rely on it being an int below
    uid = int(user_id)  # type: ignore[arg-type]
    target = next((i for i in items if i.id == server_id), None)
    remaining = [i for i in items if i.id != server_id]
    if len(remaining) == len(items):
        return False
    if target is not None:
        for key in target.env:
            _delete_secret(uid, server_id, "env", key)
        for key in target.headers:
            _delete_secret(uid, server_id, "header", key)
    _save_raw(user_id, remaining)
    return True
