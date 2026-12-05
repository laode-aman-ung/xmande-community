"""USB actuator bridges: Android ADB reverse bridge and USB Serial (COM) ports."""

from __future__ import annotations

import asyncio
import json
import os
import re
import shutil
import subprocess
import sys
from dataclasses import asdict, dataclass
from pathlib import Path
from urllib.parse import urlparse

from .mobile_bridge import bridge, make_qr_svg_data_url


@dataclass
class AdbDeviceInfo:
    serial: str
    state: str
    model: str = ""
    product: str = ""


@dataclass
class SerialPortInfo:
    port: str
    description: str


def find_adb_executable() -> str | None:
    on_path = shutil.which("adb")
    if on_path:
        return on_path
    if sys.platform == "win32":
        local_app = os.environ.get("LOCALAPPDATA", "")
        candidate = Path(local_app) / "Android" / "Sdk" / "platform-tools" / "adb.exe"
        if candidate.is_file():
            return str(candidate)
    return None


def list_adb_devices_sync() -> list[AdbDeviceInfo]:
    adb = find_adb_executable()
    if not adb:
        return []
    proc = subprocess.run([adb, "devices", "-l"], capture_output=True, text=True, timeout=10)
    if proc.returncode != 0:
        return []
    out: list[AdbDeviceInfo] = []
    for raw in proc.stdout.splitlines()[1:]:
        line = raw.strip()
        if not line:
            continue
        parts = line.split()
        if len(parts) < 2:
            continue
        serial, state = parts[0], parts[1]
        meta = {}
        for token in parts[2:]:
            if ":" in token:
                k, v = token.split(":", 1)
                meta[k] = v
        out.append(
            AdbDeviceInfo(
                serial=serial,
                state=state,
                model=meta.get("model", ""),
                product=meta.get("product", ""),
            )
        )
    return out


async def list_adb_devices() -> list[AdbDeviceInfo]:
    return await asyncio.to_thread(list_adb_devices_sync)


def pair_adb_mobile_sync(user_id: int, serial: str | None = None, mode: str = "scan", open_browser: bool = True) -> dict:
    """Expose the local mobile companion to a USB-connected Android phone via `adb reverse`."""
    adb = find_adb_executable()
    if not adb:
        raise RuntimeError("ADB executable not found. Install Android Platform Tools or add adb to PATH.")

    devices = [d for d in list_adb_devices_sync() if d.state == "device"]
    if not devices:
        raise RuntimeError("No authorized USB Android device found. Enable USB Debugging and accept the prompt.")

    target_serial = serial or devices[0].serial
    if not any(d.serial == target_serial for d in devices):
        raise RuntimeError(f"ADB device '{target_serial}' is not connected/authorized.")

    info = bridge.start(user_id, default_mode=mode)
    port = int(info["port"])
    parsed = urlparse(info["url"])
    usb_url = f"http://127.0.0.1:{port}{parsed.path}?{parsed.query}"

    rev = subprocess.run(
        [adb, "-s", target_serial, "reverse", f"tcp:{port}", f"tcp:{port}"],
        capture_output=True,
        text=True,
        timeout=10,
    )
    if rev.returncode != 0:
        raise RuntimeError(rev.stderr.strip() or "adb reverse failed")

    opened = False
    if open_browser:
        launch = subprocess.run(
            [
                adb, "-s", target_serial, "shell", "am", "start",
                "-n", "com.xone.mobile/.MainActivity",
                "--es", "xone_action", "pair",
                "--es", "pair_url", usb_url,
            ],
            capture_output=True,
            text=True,
            timeout=10,
        )
        opened = launch.returncode == 0
        if not opened:
            fallback = subprocess.run(
                [adb, "-s", target_serial, "shell", "am", "start", "-a", "android.intent.action.VIEW", "-d", usb_url],
                capture_output=True,
                text=True,
                timeout=10,
            )
            opened = fallback.returncode == 0

    return {
        "active": True,
        "serial": target_serial,
        "port": port,
        "usb_url": usb_url,
        "opened_on_phone": opened,
        "qr_svg_data_url": make_qr_svg_data_url(usb_url),
    }


async def pair_adb_mobile(user_id: int, serial: str | None = None, mode: str = "scan", open_browser: bool = True) -> dict:
    return await asyncio.to_thread(pair_adb_mobile_sync, user_id, serial, mode, open_browser)


def list_serial_ports_sync() -> list[SerialPortInfo]:
    """List available USB/hardware Serial (COM) ports."""
    if sys.platform != "win32":
        devs = sorted(Path("/dev").glob("ttyUSB*")) + sorted(Path("/dev").glob("ttyACM*"))
        return [SerialPortInfo(port=str(p), description=p.name) for p in devs]

    ps = (
        "$ports = [System.IO.Ports.SerialPort]::GetPortNames(); "
        "$pnp = Get-CimInstance Win32_PnPEntity -Filter \"ClassGuid='{4d36e978-e325-11ce-bfc1-08002be10318}'\" "
        "-ErrorAction SilentlyContinue | Select-Object Name; "
        "$out = @(); "
        "foreach ($p in $ports) { "
        "  $match = $pnp | Where-Object { $_.Name -match \"\\($p\\)\" } | Select-Object -First 1; "
        "  $desc = if ($match) { $match.Name } else { $p }; "
        "  $out += [PSCustomObject]@{ Port = $p; Description = $desc } "
        "}; "
        "$out | ConvertTo-Json -Compress"
    )
    proc = subprocess.run(["powershell", "-NoProfile", "-NonInteractive", "-Command", ps], capture_output=True, text=True, timeout=15)
    if proc.returncode != 0 or not proc.stdout.strip():
        return []
    raw = json.loads(proc.stdout)
    items = raw if isinstance(raw, list) else [raw]
    return [
        SerialPortInfo(port=str(i["Port"]), description=str(i.get("Description") or i["Port"]))
        for i in items
        if isinstance(i, dict) and i.get("Port")
    ]


async def list_serial_ports() -> list[SerialPortInfo]:
    return await asyncio.to_thread(list_serial_ports_sync)


def serial_send_sync(
    port: str,
    data: str,
    baud_rate: int = 9600,
    append_newline: bool = True,
    read_timeout_ms: int = 800,
) -> dict:
    """Send a command/payload to a USB Serial (COM) port and read any immediate response."""
    if sys.platform != "win32":
        raise RuntimeError("Built-in SerialPort helper is currently implemented for Windows COM ports.")
    # The port and baud rate go into a PowerShell script: accept only real COM port names and
    # sane integer rates, never arbitrary text.
    if not re.fullmatch(r"COM\d{1,3}", port.strip(), re.IGNORECASE):
        raise ValueError(f"'{port}' isn't a COM port name (expected e.g. COM3).")
    port = port.strip().upper()
    if not isinstance(baud_rate, int) or not 300 <= baud_rate <= 4_000_000:
        raise ValueError(f"Unsupported baud rate {baud_rate!r}.")

    payload = data + ("\n" if append_newline else "")
    escaped_port = port.replace("'", "''")
    escaped_payload = payload.replace("'", "''")
    ps = f"""
$sp = New-Object System.IO.Ports.SerialPort '{escaped_port}', {int(baud_rate)}, 'None', 8, 'One'
$sp.ReadTimeout = {int(read_timeout_ms)}
$sp.WriteTimeout = 2000
$sp.Open()
try {{
  $sp.Write('{escaped_payload}')
  Start-Sleep -Milliseconds 150
  $resp = ''
  try {{
    while ($sp.BytesToRead -gt 0) {{
      $resp += $sp.ReadExisting()
      Start-Sleep -Milliseconds 50
    }}
  }} catch {{}}
  Write-Output $resp
}} finally {{
  $sp.Close()
}}
"""
    proc = subprocess.run(["powershell", "-NoProfile", "-NonInteractive", "-Command", ps], capture_output=True, text=True, timeout=15)
    if proc.returncode != 0:
        raise RuntimeError(proc.stderr.strip() or f"Serial write to {port} failed")
    return {
        "port": port,
        "baud_rate": baud_rate,
        "sent": data,
        "response": proc.stdout.strip(),
    }


async def serial_send(
    port: str,
    data: str,
    baud_rate: int = 9600,
    append_newline: bool = True,
    read_timeout_ms: int = 800,
) -> dict:
    return await asyncio.to_thread(serial_send_sync, port, data, baud_rate, append_newline, read_timeout_ms)
