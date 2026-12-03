"""Saved serial (USB COM port) devices, per XMANDE user: Arduino, ESP32 and other boards.

A device is a name, a COM port, a baud rate, named commands (e.g. led_on=LED ON) and a risk
(see named_commands.py): "low" devices the Assistant drives directly, "ask" devices always
wait for the user's Allow click. The user's own buttons always send directly.
"""

from __future__ import annotations

import json
import re
import threading
from dataclasses import asdict, dataclass, field
from pathlib import Path
from typing import Any

from . import actuator_log, usb_bridge
from .named_commands import Risk, check_name, check_risk, clean_commands, find_by_ref, slug
from .paths import data_dir, user_scope

_lock = threading.Lock()
_PORT = re.compile(r"COM\d{1,3}", re.IGNORECASE)
BAUD_RATES = (1200, 2400, 4800, 9600, 19200, 38400, 57600, 115200, 230400, 250000, 500000, 921600, 1000000)


@dataclass
class SerialDevice:
    id: str
    name: str
    port: str
    baud_rate: int = 9600
    commands: dict[str, str] = field(default_factory=dict)
    risk: Risk = "ask"
    newline: bool = True  # end each command with "\n" (what most Arduino sketches read up to)


def _file(user_id: int | None) -> Path:
    return data_dir() / f"serial_devices_{user_scope(user_id)}.json"


def _load(user_id: int | None) -> list[SerialDevice]:
    path = _file(user_id)
    try:
        raw = json.loads(path.read_text(encoding="utf-8")) if path.is_file() else []
        return [SerialDevice(**item) for item in raw]
    except (ValueError, TypeError):
        return []


def _save(user_id: int | None, devices: list[SerialDevice]) -> None:
    path = _file(user_id)
    tmp = path.with_suffix(".tmp")
    tmp.write_text(json.dumps([asdict(d) for d in devices], ensure_ascii=False, indent=1), encoding="utf-8")
    tmp.replace(path)


def check_port(port: str) -> str:
    port = str(port or "").strip().upper()
    if not _PORT.fullmatch(port):
        raise ValueError(f"'{port}' isn't a COM port name (expected e.g. COM3).")
    return port


def list_devices(user_id: int | None) -> list[SerialDevice]:
    with _lock:
        return sorted(_load(user_id), key=lambda d: d.name.lower())


def upsert(
    user_id: int | None,
    name: str,
    port: str,
    commands: dict[str, Any],
    baud_rate: int = 9600,
    risk: str = "ask",
    newline: bool = True,
    device_id: str | None = None,
) -> SerialDevice:
    name = check_name(name)
    port = check_port(port)
    if int(baud_rate) not in BAUD_RATES:
        raise ValueError(f"Unsupported baud rate {baud_rate}. Use one of: {', '.join(map(str, BAUD_RATES))}.")
    clean = clean_commands(commands)
    risk_ = check_risk(risk)
    with _lock:
        devices = _load(user_id)
        did = slug(device_id or "") or slug(name) or "device"
        device = SerialDevice(did, name, port, int(baud_rate), clean, risk_, bool(newline))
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


def find(user_id: int | None, ref: str) -> SerialDevice | None:
    return find_by_ref(list_devices(user_id), ref)


async def send_command(user_id: int, device: SerialDevice, command: str, source: actuator_log.Source) -> str:
    """Write one of a saved device's commands to its port and log it; returns what happened,
    with the board's immediate reply (data, not instructions). ValueError for an unknown command."""
    key = slug(command)
    if key not in device.commands:
        raise ValueError(f"'{device.name}' has no '{command}' command. It has: {', '.join(device.commands)}.")
    payload = device.commands[key]
    value = {"device": device.id, "command": key, "port": device.port, "payload": payload}
    try:
        res = await usb_bridge.serial_send(device.port, payload, baud_rate=device.baud_rate, append_newline=device.newline)
    except Exception as exc:  # noqa: BLE001
        actuator_log.record(user_id, "serial", key, value, source, False, str(exc))
        raise
    result = f"Sent '{key}' to {device.name} ({device.port})"
    actuator_log.record(user_id, "serial", key, value, source, True, result)
    reply = str(res.get("response") or "").strip()
    return result + (f". The board replied: {reply[:500]}" if reply else ".")
