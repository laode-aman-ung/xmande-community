"""Bluetooth Low Energy (BLE) actuators: nearby scan, and saved BLE devices, per XMANDE user.

A saved device is a name, the device's Bluetooth address, the GATT characteristic its
commands are written to, named commands and a risk (see named_commands.py): "low" devices
the Assistant drives directly, "ask" devices always wait for the user's Allow click. A
payload is text, or raw bytes written as "hex:" followed by hex digits (e.g. hex:A00101A2).

Devices can also carry "readings" — sensor values to read: a characteristic, how its bytes
are laid out (READ_FORMATS), a scale and a unit, and whether the value is read directly or
only arrives as a notification (many battery-powered sensors work that way). Reading
changes nothing on the device, so the Assistant reads directly.

Classic Bluetooth serial boards (HC-05/HC-06, ESP32 "SPP") don't need this: once paired
in Windows they appear as COM ports and work as serial devices.
"""

from __future__ import annotations

import asyncio
import json
import re
import struct
import threading
from dataclasses import asdict, dataclass, field
from pathlib import Path
from typing import Any

from . import actuator_log
from .named_commands import Risk, check_name, check_risk, clean_commands, find_by_ref, slug
from .paths import data_dir, user_scope

_lock = threading.Lock()
_ADDRESS = re.compile(r"(?:[0-9A-Fa-f]{2}:){5}[0-9A-Fa-f]{2}|[0-9A-Fa-f]{8}-(?:[0-9A-Fa-f]{4}-){3}[0-9A-Fa-f]{12}")
_UUID = re.compile(r"[0-9A-Fa-f]{4}|[0-9A-Fa-f]{8}|[0-9A-Fa-f]{8}-(?:[0-9A-Fa-f]{4}-){3}[0-9A-Fa-f]{12}")
SCAN_SECONDS = 6.0
CONNECT_TIMEOUT_S = 15.0
NOTIFY_WAIT_S = 12.0
MAX_READINGS = 10

# How a reading's bytes become a number: struct format and size (little/big endian).
READ_FORMATS: dict[str, str] = {
    "uint8": "<B",
    "int8": "<b",
    "uint16le": "<H",
    "uint16be": ">H",
    "int16le": "<h",
    "int16be": ">h",
    "uint32le": "<I",
    "uint32be": ">I",
    "int32le": "<i",
    "int32be": ">i",
    "float32le": "<f",
    "utf8": "",
    "hex": "",
}


class BleError(RuntimeError):
    pass


@dataclass
class BleDevice:
    id: str
    name: str
    address: str
    characteristic: str
    commands: dict[str, str] = field(default_factory=dict)
    risk: Risk = "ask"
    with_response: bool = True
    readings: list[dict[str, Any]] = field(default_factory=list)


def check_address(address: str) -> str:
    address = str(address or "").strip()
    if not _ADDRESS.fullmatch(address):
        raise ValueError(f"'{address}' isn't a Bluetooth address (e.g. AA:BB:CC:DD:EE:FF).")
    return address.upper()


def check_characteristic(uuid: str) -> str:
    uuid = str(uuid or "").strip().lower()
    if not _UUID.fullmatch(uuid):
        raise ValueError(f"'{uuid}' isn't a characteristic UUID (e.g. ffe1 or a full UUID).")
    return uuid


def clean_readings(readings: list[dict[str, Any]] | None) -> list[dict[str, Any]]:
    out: list[dict[str, Any]] = []
    for raw in readings or []:
        name = slug(raw.get("name") or "")
        if not name:
            raise ValueError("Every reading needs a name, e.g. temperature.")
        fmt = str(raw.get("format") or "uint8").lower()
        if fmt not in READ_FORMATS:
            raise ValueError(f"Unknown format '{fmt}'. Use one of: {', '.join(READ_FORMATS)}.")
        try:
            scale = float(raw.get("scale", 1) or 1)
        except (TypeError, ValueError) as exc:
            raise ValueError(f"The scale for '{name}' must be a number.") from exc
        out.append(
            {
                "name": name,
                "characteristic": check_characteristic(raw.get("characteristic") or ""),
                "format": fmt,
                "scale": scale,
                "unit": str(raw.get("unit") or "")[:12],
                "notify": bool(raw.get("notify")),
            }
        )
    if len(out) > MAX_READINGS:
        raise ValueError(f"At most {MAX_READINGS} readings per device.")
    if len({r["name"] for r in out}) != len(out):
        raise ValueError("Reading names must be different.")
    return out


def decode_value(data: bytes, fmt: str, scale: float = 1.0) -> Any:
    """A reading's raw bytes as a value: a scaled number, text, or hex."""
    if fmt == "utf8":
        return data.decode("utf-8", errors="replace").strip("\x00").strip()
    if fmt == "hex":
        return data.hex()
    code = READ_FORMATS[fmt]
    size = struct.calcsize(code)
    if len(data) < size:
        raise ValueError(f"Got {len(data)} byte(s), {fmt} needs {size}.")
    raw = struct.unpack(code, bytes(data[:size]))[0]
    if scale == 1 and isinstance(raw, int):
        return raw  # 85, not 85.0
    return round(raw * scale, 6)


def encode_payload(payload: str) -> bytes:
    if payload.lower().startswith("hex:"):
        digits = re.sub(r"[\s:]", "", payload[4:])
        try:
            return bytes.fromhex(digits)
        except ValueError as exc:
            raise ValueError(f"'{payload}' isn't valid hex.") from exc
    return payload.encode("utf-8")


def _file(user_id: int | None) -> Path:
    return data_dir() / f"ble_devices_{user_scope(user_id)}.json"


def _load(user_id: int | None) -> list[BleDevice]:
    path = _file(user_id)
    try:
        raw = json.loads(path.read_text(encoding="utf-8")) if path.is_file() else []
        return [BleDevice(**item) for item in raw]
    except (ValueError, TypeError):
        return []


def _save(user_id: int | None, devices: list[BleDevice]) -> None:
    path = _file(user_id)
    tmp = path.with_suffix(".tmp")
    tmp.write_text(json.dumps([asdict(d) for d in devices], ensure_ascii=False, indent=1), encoding="utf-8")
    tmp.replace(path)


def list_devices(user_id: int | None) -> list[BleDevice]:
    with _lock:
        return sorted(_load(user_id), key=lambda d: d.name.lower())


def upsert(
    user_id: int | None,
    name: str,
    address: str,
    characteristic: str,
    commands: dict[str, Any],
    risk: str = "ask",
    with_response: bool = True,
    device_id: str | None = None,
    readings: list[dict[str, Any]] | None = None,
) -> BleDevice:
    name = check_name(name)
    address = check_address(address)
    clean_readings_ = clean_readings(readings)
    # A pure sensor has readings and no commands (and then needs no write characteristic).
    clean = clean_commands(commands) if commands or not clean_readings_ else {}
    characteristic = check_characteristic(characteristic) if clean or characteristic else ""
    for key, payload in clean.items():
        encode_payload(payload)  # reject bad hex now, not at send time
    risk_ = check_risk(risk)
    with _lock:
        devices = _load(user_id)
        did = slug(device_id or "") or slug(name) or "device"
        device = BleDevice(did, name, address, characteristic, clean, risk_, bool(with_response), clean_readings_)
        _save(user_id, [d for d in devices if d.id != did] + [device])
    return device


def delete(user_id: int | None, device_id: str) -> bool:
    with _lock:
        devices = _load(user_id)
        remaining = [d for d in devices if d.id != device_id]
        if len(remaining) == len(devices):
            return False
        _save(user_id, remaining)
        return True


def find(user_id: int | None, ref: str) -> BleDevice | None:
    return find_by_ref(list_devices(user_id), ref)


async def scan(seconds: float = SCAN_SECONDS) -> list[dict[str, Any]]:
    """Nearby BLE devices, strongest signal first."""
    try:
        from bleak import BleakScanner

        found = await BleakScanner.discover(timeout=seconds, return_adv=True)
    except Exception as exc:  # noqa: BLE001 - adapter off, no Bluetooth, permissions
        raise BleError(f"Bluetooth scan failed: {exc}. Is Bluetooth turned on?") from exc
    out = [
        {"address": dev.address, "name": dev.name or adv.local_name or "", "rssi": adv.rssi}
        for dev, adv in found.values()
    ]
    return sorted(out, key=lambda d: d["rssi"] if d["rssi"] is not None else -999, reverse=True)


async def _write(address: str, characteristic: str, data: bytes, with_response: bool) -> None:
    from bleak import BleakClient

    async with BleakClient(address, timeout=CONNECT_TIMEOUT_S) as client:
        await client.write_gatt_char(characteristic, data, response=with_response)


async def send_command(user_id: int, device: BleDevice, command: str, source: actuator_log.Source) -> str:
    """Write one of a saved device's commands to its characteristic and log it.
    ValueError for an unknown command, BleError when the device can't be reached."""
    key = slug(command)
    if key not in device.commands:
        raise ValueError(f"'{device.name}' has no '{command}' command. It has: {', '.join(device.commands)}.")
    payload = device.commands[key]
    value = {"device": device.id, "command": key, "address": device.address}
    try:
        await _write(device.address, device.characteristic, encode_payload(payload), device.with_response)
    except Exception as exc:  # noqa: BLE001
        actuator_log.record(user_id, "bluetooth", key, value, source, False, str(exc))
        raise BleError(f"Couldn't reach {device.name} over Bluetooth: {exc}") from exc
    result = f"Sent '{key}' to {device.name} over Bluetooth"
    actuator_log.record(user_id, "bluetooth", key, value, source, True, result)
    return result + "."


async def _read_all(address: str, readings: list[dict[str, Any]]) -> list[dict[str, Any]]:
    """Connect once and read every reading (waiting for a notification where needed)."""
    from bleak import BleakClient

    results: list[dict[str, Any]] = []
    async with BleakClient(address, timeout=CONNECT_TIMEOUT_S) as client:
        for r in readings:
            entry: dict[str, Any] = {"name": r["name"], "unit": r.get("unit", "")}
            try:
                if r.get("notify"):
                    got: asyncio.Future[bytes] = asyncio.get_running_loop().create_future()

                    def on_value(_char: Any, data: bytearray, fut: asyncio.Future[bytes] = got) -> None:
                        if not fut.done():
                            fut.set_result(bytes(data))

                    await client.start_notify(r["characteristic"], on_value)
                    try:
                        data = await asyncio.wait_for(got, timeout=NOTIFY_WAIT_S)
                    finally:
                        try:
                            await client.stop_notify(r["characteristic"])
                        except Exception:  # noqa: BLE001 - already disconnected
                            pass
                else:
                    data = bytes(await client.read_gatt_char(r["characteristic"]))
                entry["value"] = decode_value(data, r["format"], r.get("scale", 1.0))
            except asyncio.TimeoutError:
                entry["error"] = f"no value within {NOTIFY_WAIT_S:.0f}s"
            except Exception as exc:  # noqa: BLE001 - one bad reading shouldn't hide the others
                entry["error"] = str(exc)
            results.append(entry)
    return results


def format_readings(device_name: str, results: list[dict[str, Any]]) -> str:
    parts = []
    for r in results:
        if "error" in r:
            parts.append(f"{r['name']}: couldn't read ({r['error']})")
        else:
            unit = f" {r['unit']}" if r.get("unit") else ""
            parts.append(f"{r['name']}: {r['value']}{unit}")
    return f"{device_name} — " + "; ".join(parts)


async def read_sensors(user_id: int, device: BleDevice, source: actuator_log.Source, only: str | None = None) -> list[dict[str, Any]]:
    """Read a saved device's readings (all, or just `only`) and log it. ValueError if it has
    none / no such reading, BleError if the device can't be reached."""
    readings = device.readings
    if only:
        readings = [r for r in readings if r["name"] == slug(only)]
        if not readings:
            raise ValueError(f"'{device.name}' has no '{only}' reading. It has: {', '.join(r['name'] for r in device.readings) or 'none'}.")
    if not readings:
        raise ValueError(f"'{device.name}' has no sensor readings set up.")
    value = {"device": device.id, "readings": [r["name"] for r in readings]}
    try:
        results = await _read_all(device.address, readings)
    except Exception as exc:  # noqa: BLE001
        actuator_log.record(user_id, "bluetooth", "read", value, source, False, str(exc))
        raise BleError(f"Couldn't reach {device.name} over Bluetooth: {exc}") from exc
    ok = any("value" in r for r in results)
    actuator_log.record(user_id, "bluetooth", "read", value, source, ok, format_readings(device.name, results))
    return results
