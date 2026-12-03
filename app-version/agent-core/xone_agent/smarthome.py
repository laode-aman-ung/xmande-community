"""Smart Home actuator backend: Home Assistant REST API + pure-Python MQTT 3.1.1 client.

Settings and secrets are per XMANDE user (`smarthome_u<id>.json`, keyring
`smarthome_ha_u<id>` / `smarthome_mqtt_u<id>`): a Home Assistant token can open doors,
so another XMANDE user on this PC must never be able to use it. Settings saved by the
earlier machine-wide version move to the first user who opens them.
"""

from __future__ import annotations

import asyncio
import json
import socket
import struct
import time
from dataclasses import asdict, dataclass
from pathlib import Path
from typing import Any

import httpx

from .config import clear_api_key, get_api_key, set_api_key
from .paths import data_dir, user_scope

_LEGACY_HA_TOKEN_KEY = "smarthome_ha"
_LEGACY_MQTT_PASS_KEY = "smarthome_mqtt"


@dataclass
class SmartHomeConfig:
    ha_url: str = ""
    mqtt_host: str = ""
    mqtt_port: int = 1883
    mqtt_username: str = ""


def _config_path(user_id: int | None) -> Path:
    return data_dir() / f"smarthome_{user_scope(user_id)}.json"


def _ha_token_key(user_id: int | None) -> str:
    return f"{_LEGACY_HA_TOKEN_KEY}_{user_scope(user_id)}"


def _mqtt_pass_key(user_id: int | None) -> str:
    return f"{_LEGACY_MQTT_PASS_KEY}_{user_scope(user_id)}"


def _adopt_legacy(user_id: int | None) -> None:
    """Move settings from the old machine-wide file and keys to this user, once."""
    legacy = data_dir() / "smarthome.json"
    target = _config_path(user_id)
    if not legacy.is_file() or target.is_file():
        return
    legacy.replace(target)
    for old, new in ((_LEGACY_HA_TOKEN_KEY, _ha_token_key(user_id)), (_LEGACY_MQTT_PASS_KEY, _mqtt_pass_key(user_id))):
        value = get_api_key(old)
        if value:
            set_api_key(new, value)
            clear_api_key(old)


def load_config(user_id: int | None) -> SmartHomeConfig:
    _adopt_legacy(user_id)
    path = _config_path(user_id)
    if not path.is_file():
        return SmartHomeConfig()
    try:
        raw = json.loads(path.read_text(encoding="utf-8"))
        if not isinstance(raw, dict):
            return SmartHomeConfig()
        return SmartHomeConfig(
            ha_url=str(raw.get("ha_url") or "").rstrip("/"),
            mqtt_host=str(raw.get("mqtt_host") or ""),
            mqtt_port=int(raw.get("mqtt_port") or 1883),
            mqtt_username=str(raw.get("mqtt_username") or ""),
        )
    except (OSError, json.JSONDecodeError, ValueError):
        return SmartHomeConfig()


def save_config(
    user_id: int | None,
    *,
    ha_url: str = "",
    ha_token: str | None = None,
    mqtt_host: str = "",
    mqtt_port: int = 1883,
    mqtt_username: str = "",
    mqtt_password: str | None = None,
) -> dict:
    cfg = SmartHomeConfig(
        ha_url=ha_url.strip().rstrip("/"),
        mqtt_host=mqtt_host.strip(),
        mqtt_port=int(mqtt_port) if mqtt_port else 1883,
        mqtt_username=mqtt_username.strip(),
    )
    _adopt_legacy(user_id)
    _config_path(user_id).write_text(json.dumps(asdict(cfg), indent=2), encoding="utf-8")

    if ha_token is not None:
        if ha_token.strip():
            set_api_key(_ha_token_key(user_id), ha_token.strip())
        else:
            clear_api_key(_ha_token_key(user_id))

    if mqtt_password is not None:
        if mqtt_password.strip():
            set_api_key(_mqtt_pass_key(user_id), mqtt_password.strip())
        else:
            clear_api_key(_mqtt_pass_key(user_id))

    return public_config(user_id)


def get_ha_token(user_id: int | None) -> str | None:
    _adopt_legacy(user_id)
    return get_api_key(_ha_token_key(user_id))


def get_mqtt_password(user_id: int | None) -> str | None:
    _adopt_legacy(user_id)
    return get_api_key(_mqtt_pass_key(user_id))


def public_config(user_id: int | None) -> dict:
    cfg = load_config(user_id)
    return {
        **asdict(cfg),
        "ha_configured": bool(cfg.ha_url and get_ha_token(user_id)),
        "mqtt_configured": bool(cfg.mqtt_host),
        "mqtt_has_password": bool(get_mqtt_password(user_id)),
    }


# --- Home Assistant REST API ---


def _ha_headers(user_id: int | None) -> tuple[str, dict[str, str]]:
    cfg = load_config(user_id)
    token = get_ha_token(user_id)
    if not cfg.ha_url or not token:
        raise RuntimeError("Home Assistant URL or Access Token is not configured in Smart Home settings.")
    return cfg.ha_url, {"Authorization": f"Bearer {token}", "Content-Type": "application/json"}


async def ha_list_states(
    user_id: int | None,
    domain: str | None = None,
    transport: httpx.AsyncBaseTransport | None = None,
) -> list[dict[str, Any]]:
    base_url, headers = _ha_headers(user_id)
    async with httpx.AsyncClient(base_url=base_url, timeout=12.0, transport=transport) as client:
        res = await client.get("/api/states", headers=headers)
        if res.status_code >= 400:
            raise RuntimeError(f"Home Assistant returned {res.status_code}: {res.text}")
        states = res.json()
    if not isinstance(states, list):
        return []
    out: list[dict[str, Any]] = []
    for item in states:
        if not isinstance(item, dict):
            continue
        eid = str(item.get("entity_id") or "")
        if domain and not eid.startswith(f"{domain}."):
            continue
        attrs = item.get("attributes") or {}
        out.append(
            {
                "entity_id": eid,
                "domain": eid.split(".", 1)[0] if "." in eid else "",
                "state": item.get("state"),
                "friendly_name": attrs.get("friendly_name") or eid,
                "attributes": attrs,
                "last_changed": item.get("last_changed"),
            }
        )
    return out


async def ha_get_state(
    user_id: int | None,
    entity_id: str,
    transport: httpx.AsyncBaseTransport | None = None,
) -> dict[str, Any]:
    base_url, headers = _ha_headers(user_id)
    async with httpx.AsyncClient(base_url=base_url, timeout=12.0, transport=transport) as client:
        res = await client.get(f"/api/states/{entity_id}", headers=headers)
        if res.status_code >= 400:
            raise RuntimeError(f"Home Assistant returned {res.status_code}: {res.text}")
        return res.json()


async def ha_call_service(
    user_id: int | None,
    domain: str,
    service: str,
    entity_id: str | None = None,
    data: dict[str, Any] | None = None,
    transport: httpx.AsyncBaseTransport | None = None,
) -> list[dict[str, Any]]:
    base_url, headers = _ha_headers(user_id)
    payload: dict[str, Any] = dict(data or {})
    if entity_id:
        payload["entity_id"] = entity_id
    async with httpx.AsyncClient(base_url=base_url, timeout=12.0, transport=transport) as client:
        res = await client.post(f"/api/services/{domain}/{service}", headers=headers, json=payload)
        if res.status_code >= 400:
            raise RuntimeError(f"Home Assistant returned {res.status_code}: {res.text}")
        body = res.json()
        return body if isinstance(body, list) else []


# --- Pure-Python MQTT 3.1.1 Client (zero external dependencies) ---


def _encode_remaining_length(length: int) -> bytes:
    out = bytearray()
    while True:
        byte = length % 128
        length //= 128
        if length > 0:
            byte |= 0x80
        out.append(byte)
        if length == 0:
            break
    return bytes(out)


def _encode_str(s: str) -> bytes:
    raw = s.encode("utf-8")
    return struct.pack("!H", len(raw)) + raw


def _build_connect_packet(client_id: str, username: str = "", password: str = "") -> bytes:
    flags = 0x02  # CleanSession
    payload = bytearray(_encode_str(client_id))
    if username:
        flags |= 0x80
        payload.extend(_encode_str(username))
    if password:
        flags |= 0x40
        payload.extend(_encode_str(password))
    var_header = _encode_str("MQTT") + bytes([4, flags]) + struct.pack("!H", 30)
    remaining = bytes(var_header) + bytes(payload)
    return b"\x10" + _encode_remaining_length(len(remaining)) + remaining


def _build_publish_packet(topic: str, payload: str, retain: bool = False) -> bytes:
    header_byte = 0x30 | (0x01 if retain else 0x00)
    body = _encode_str(topic) + payload.encode("utf-8")
    return bytes([header_byte]) + _encode_remaining_length(len(body)) + body


def _recv_exact(sock: socket.socket, n: int) -> bytes:
    buf = bytearray()
    while len(buf) < n:
        chunk = sock.recv(n - len(buf))
        if not chunk:
            raise ConnectionError("MQTT broker closed connection unexpectedly.")
        buf.extend(chunk)
    return bytes(buf)


def _mqtt_connect(host: str, port: int, username: str, password: str, timeout_s: float = 5.0) -> socket.socket:
    sock = socket.create_connection((host, port), timeout=timeout_s)
    client_id = f"xone-{int(time.time() * 1000)}"
    sock.sendall(_build_connect_packet(client_id, username=username, password=password))
    hdr = _recv_exact(sock, 4)
    if hdr[0] != 0x20 or hdr[1] != 0x02:
        sock.close()
        raise RuntimeError("Invalid MQTT CONNACK packet.")
    if hdr[3] != 0:
        code = hdr[3]
        sock.close()
        raise RuntimeError(f"MQTT connection refused (code {code}).")
    return sock


def mqtt_publish_sync(user_id: int | None, topic: str, payload: str, retain: bool = False) -> dict[str, Any]:
    cfg = load_config(user_id)
    if not cfg.mqtt_host:
        raise RuntimeError("MQTT broker host is not configured in Smart Home settings.")
    password = get_mqtt_password(user_id) or ""
    sock = _mqtt_connect(cfg.mqtt_host, cfg.mqtt_port, cfg.mqtt_username, password)
    try:
        sock.sendall(_build_publish_packet(topic, payload, retain=retain))
        sock.sendall(b"\xe0\x00")  # DISCONNECT
    finally:
        sock.close()
    return {"published": True, "broker": f"{cfg.mqtt_host}:{cfg.mqtt_port}", "topic": topic, "payload": payload}


async def mqtt_publish(user_id: int | None, topic: str, payload: str, retain: bool = False) -> dict[str, Any]:
    return await asyncio.to_thread(mqtt_publish_sync, user_id, topic, payload, retain)


def mqtt_probe_sync(user_id: int | None) -> dict[str, Any]:
    cfg = load_config(user_id)
    if not cfg.mqtt_host:
        raise RuntimeError("MQTT broker host is not configured.")
    password = get_mqtt_password(user_id) or ""
    started = time.monotonic()
    sock = _mqtt_connect(cfg.mqtt_host, cfg.mqtt_port, cfg.mqtt_username, password)
    try:
        sock.sendall(b"\xe0\x00")
    finally:
        sock.close()
    return {"connected": True, "broker": f"{cfg.mqtt_host}:{cfg.mqtt_port}", "latency_s": round(time.monotonic() - started, 3)}


async def mqtt_probe(user_id: int | None) -> dict[str, Any]:
    return await asyncio.to_thread(mqtt_probe_sync, user_id)
