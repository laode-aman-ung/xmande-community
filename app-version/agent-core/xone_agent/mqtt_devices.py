"""Saved MQTT devices, per XMANDE user: a name, a command topic and named commands.

So nobody has to type `cmnd/lamp1/POWER` = `ON`, and each device carries its own risk
(see named_commands.py): "low" devices the Assistant switches directly, "ask" devices
always wait for the user's Allow click. The user's own buttons always work directly.
"""

from __future__ import annotations

import json
import threading
from dataclasses import asdict, dataclass, field
from pathlib import Path
from typing import Any

from . import actuator_log, smarthome
from .named_commands import MAX_PAYLOAD, Risk, check_name, check_risk, clean_commands, find_by_ref, slug
from .paths import data_dir, user_scope

__all__ = ["MqttDevice", "Risk", "delete", "find", "list_devices", "send_command", "slug", "upsert", "validate"]

_lock = threading.Lock()


@dataclass
class MqttDevice:
    id: str
    name: str
    topic: str
    commands: dict[str, str] = field(default_factory=dict)
    risk: Risk = "ask"
    retain: bool = False


def _file(user_id: int | None) -> Path:
    return data_dir() / f"mqtt_devices_{user_scope(user_id)}.json"


def _load(user_id: int | None) -> list[MqttDevice]:
    path = _file(user_id)
    try:
        raw = json.loads(path.read_text(encoding="utf-8")) if path.is_file() else []
        return [MqttDevice(**item) for item in raw]
    except (ValueError, TypeError):
        return []


def _save(user_id: int | None, devices: list[MqttDevice]) -> None:
    path = _file(user_id)
    tmp = path.with_suffix(".tmp")
    tmp.write_text(json.dumps([asdict(d) for d in devices], ensure_ascii=False, indent=1), encoding="utf-8")
    tmp.replace(path)


def validate(name: str, topic: str, commands: dict[str, Any], risk: str) -> tuple[str, str, dict[str, str], Risk]:
    name = check_name(name)
    topic = str(topic or "").strip()
    if not topic or len(topic) > MAX_PAYLOAD:
        raise ValueError("A device needs a command topic (up to 256 characters).")
    if "+" in topic or "#" in topic:
        raise ValueError("The command topic can't contain MQTT wildcards (+ or #).")
    return name, topic, clean_commands(commands), check_risk(risk)


def list_devices(user_id: int | None) -> list[MqttDevice]:
    with _lock:
        return sorted(_load(user_id), key=lambda d: d.name.lower())


def upsert(
    user_id: int | None,
    name: str,
    topic: str,
    commands: dict[str, Any],
    risk: str = "ask",
    retain: bool = False,
    device_id: str | None = None,
) -> MqttDevice:
    name, topic, clean, risk_ = validate(name, topic, commands, risk)
    with _lock:
        devices = _load(user_id)
        did = slug(device_id or "") or slug(name) or "device"
        device = MqttDevice(id=did, name=name, topic=topic, commands=clean, risk=risk_, retain=bool(retain))
        devices = [d for d in devices if d.id != did] + [device]
        _save(user_id, devices)
    return device


def delete(user_id: int | None, device_id: str) -> bool:
    with _lock:
        devices = _load(user_id)
        remaining = [d for d in devices if d.id != device_id]
        if len(remaining) == len(devices):
            return False
        _save(user_id, remaining)
        return True


def find(user_id: int | None, ref: str) -> MqttDevice | None:
    return find_by_ref(list_devices(user_id), ref)


async def send_command(user_id: int, device: MqttDevice, command: str, source: actuator_log.Source) -> str:
    """Publish one of a saved device's commands, and log it. Raises ValueError for an unknown command."""
    key = slug(command)
    if key not in device.commands:
        raise ValueError(f"'{device.name}' has no '{command}' command. It has: {', '.join(device.commands)}.")
    payload = device.commands[key]
    value = {"device": device.id, "command": key, "topic": device.topic, "payload": payload}
    try:
        await smarthome.mqtt_publish(user_id, device.topic, payload, retain=device.retain)
    except Exception as exc:  # noqa: BLE001
        actuator_log.record(user_id, "mqtt", key, value, source, False, str(exc))
        raise
    result = f"Sent '{key}' to {device.name}"
    actuator_log.record(user_id, "mqtt", key, value, source, True, result)
    return result + "."
