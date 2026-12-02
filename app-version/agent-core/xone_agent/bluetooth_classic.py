"""Windows Bluetooth Classic + BLE discovery, pairing, audio output switching, and file transfer.

Complements ``ble_devices.py`` (which handles BLE GATT sensors/commands) and
``serial_devices.py`` (which handles paired Bluetooth SPP COM ports).
"""

from __future__ import annotations

import asyncio
import json
import re
import subprocess
import sys
from dataclasses import asdict, dataclass
from pathlib import Path
from typing import Any

from . import actuator_log
from .devices import _run_powershell

_WINRT_PREAMBLE = (
    "Add-Type -AssemblyName System.Runtime.WindowsRuntime; "
    "$null = [Windows.Devices.Enumeration.DeviceInformation, Windows.Devices.Enumeration, ContentType=WindowsRuntime]; "
    "$asTaskGeneric = ([System.WindowsRuntimeSystemExtensions].GetMethods() | Where-Object { "
    "  $_.Name -eq 'AsTask' -and $_.GetParameters().Count -eq 1 -and "
    "  $_.GetParameters()[0].ParameterType.Name -like 'IAsyncOperation*' "
    "})[0]; "
    "function Await($op, $type) { "
    "  $net = $asTaskGeneric.MakeGenericMethod($type).Invoke($null, @($op)); "
    "  $net.Wait(-1) | Out-Null; $net.Result "
    "}; "
)

_MAC_RE = re.compile(r"([0-9a-fA-F]{2}(?::[0-9a-fA-F]{2}){5})")


class BluetoothClassicError(RuntimeError):
    """Bluetooth discovery, pairing, audio, or file-transfer failure."""


@dataclass
class BluetoothDeviceInfo:
    id: str
    name: string_name  # type: ignore[name-defined]
    address: str
    protocol: str  # "classic" | "ble"
    paired: bool
    connected: bool
    category: str  # "audio" | "phone" | "tv" | "computer" | "other"


# Fix type annotation cleanly
BluetoothDeviceInfo.__annotations__["name"] = str


def _infer_category(name: str, raw_cat: str) -> str:
    hay = f"{name} {raw_cat}".lower()
    if any(k in hay for k in ("headset", "headphone", "earbud", "freebuds", "airpods", "buds", "speaker", "audio", "soundbar", "jbl", "sony wh", "bose")):
        return "audio"
    if any(k in hay for k in ("phone", "moto", "iphone", "galaxy", "pixel", "xiaomi", "redmi", "poco", "oppo", "vivo", "realme", "huawei")):
        return "phone"
    if any(k in hay for k in ("tv", "mibox", "bravia", "chromecast", "shield")):
        return "tv"
    if any(k in hay for k in ("computer", "laptop", "desktop", "pc", "macbook")):
        return "computer"
    return "other"


def _ps_quote(value: str) -> str:
    return "'" + value.replace("'", "''") + "'"


def scan_devices_sync() -> list[BluetoothDeviceInfo]:
    """Discover nearby & paired Bluetooth Classic + BLE devices via Windows WinRT."""
    if sys.platform != "win32":
        return []
    ps = (
        _WINRT_PREAMBLE
        + "$aqs = 'System.Devices.Aep.ProtocolId:=\"{e0cbf06c-cd8b-4647-bb8a-263b43f0f974}\" OR "
        + "System.Devices.Aep.ProtocolId:=\"{bb7bb05e-5972-42b5-94fc-76eaa7084d49}\"'; "
        + "$props = [string[]]@('System.Devices.Aep.DeviceAddress','System.Devices.Aep.IsConnected','System.Devices.Aep.Category'); "
        + "$col = Await ([Windows.Devices.Enumeration.DeviceInformation]::FindAllAsync($aqs, $props, "
        + "[Windows.Devices.Enumeration.DeviceInformationKind]::AssociationEndpoint)) "
        + "([Windows.Devices.Enumeration.DeviceInformationCollection]); "
        + "$out = @(); "
        + "foreach ($d in $col) { "
        + "  $n = [string]$d.Name; if (-not $n.Trim()) { continue }; "
        + "  $addr = [string]$d.Properties['System.Devices.Aep.DeviceAddress']; "
        + "  $conn = $false; try { $conn = [bool]$d.Properties['System.Devices.Aep.IsConnected'] } catch {}; "
        + "  $cat = ''; try { $cat = [string]($d.Properties['System.Devices.Aep.Category'] -join ',') } catch {}; "
        + "  $out += [PSCustomObject]@{ Id=$d.Id; Name=$n; Address=$addr; Paired=[bool]$d.Pairing.IsPaired; Connected=$conn; Category=$cat } "
        + "}; "
        + "$out | ConvertTo-Json -Compress"
    )
    proc = _run_powershell(ps, timeout=25)
    if proc.returncode != 0:
        raise BluetoothClassicError(proc.stderr.strip() or "Bluetooth discovery failed.")
    raw_out = proc.stdout.strip()
    if not raw_out:
        return []
    raw = json.loads(raw_out)
    items = raw if isinstance(raw, list) else [raw]
    devices: list[BluetoothDeviceInfo] = []
    seen_ids: set[str] = set()
    for item in items:
        if not isinstance(item, dict) or not item.get("Id"):
            continue
        dev_id = str(item["Id"])
        if dev_id in seen_ids:
            continue
        seen_ids.add(dev_id)
        name = str(item.get("Name") or "").strip()
        if not name:
            continue
        addr = str(item.get("Address") or "").strip()
        if not addr:
            m = _MAC_RE.search(dev_id)
            addr = m.group(1) if m else ""
        protocol = "ble" if dev_id.startswith("BluetoothLE#") else "classic"
        devices.append(
            BluetoothDeviceInfo(
                id=dev_id,
                name=name,
                address=addr,
                protocol=protocol,
                paired=bool(item.get("Paired")),
                connected=bool(item.get("Connected")),
                category=_infer_category(name, str(item.get("Category") or "")),
            )
        )
    # Sort: connected first, then paired, then classic before ble, then name.
    devices.sort(key=lambda d: (not d.connected, not d.paired, d.protocol != "classic", d.name.lower()))
    return devices


async def scan_devices() -> list[BluetoothDeviceInfo]:
    return await asyncio.to_thread(scan_devices_sync)


def pair_device_sync(device_id: str, user_id: int | None = None, source: actuator_log.Source = "user") -> dict[str, Any]:
    """Pair a Bluetooth device by its WinRT DeviceInformation.Id.

    Uses ``Pairing.Custom`` with ``ConfirmOnly`` first so Android phones (which use
    6-digit numeric comparison) can be paired without a UWP window, falling back to
    standard ``PairAsync()`` and opening Windows Bluetooth settings if interactive
    PIN entry is required.
    """
    if sys.platform != "win32":
        raise BluetoothClassicError("Bluetooth pairing is supported on Windows.")
    if not device_id.strip():
        raise BluetoothClassicError("Missing device id.")
    ps = (
        _WINRT_PREAMBLE
        + f"$d = Await ([Windows.Devices.Enumeration.DeviceInformation]::CreateFromIdAsync({_ps_quote(device_id)})) ([Windows.Devices.Enumeration.DeviceInformation]); "
        + "if ($null -eq $d) { throw 'Device not found' }; "
        + "if ($d.Pairing.IsPaired) { "
        + "  [PSCustomObject]@{ Name=$d.Name; Paired=$true; Status='AlreadyPaired' } | ConvertTo-Json -Compress; exit 0 "
        + "}; "
        + "$res = $null; "
        + "try { "
        + "  $custom = $d.Pairing.Custom; "
        + "  $sub = Register-ObjectEvent -InputObject $custom -EventName PairingRequested -Action { $EventArgs.Accept() }; "
        + "  try { "
        + "    $kinds = [Windows.Devices.Enumeration.DevicePairingKinds]::ConfirmOnly -bor [Windows.Devices.Enumeration.DevicePairingKinds]::ConfirmPinMatch; "
        + "    $res = Await ($custom.PairAsync($kinds)) ([Windows.Devices.Enumeration.DevicePairingResult]); "
        + "  } finally { Unregister-Event -SubscriptionId $sub.Id -ErrorAction SilentlyContinue } "
        + "} catch {}; "
        + "if ($null -eq $res -or ($res.Status -ne 'Paired' -and $res.Status -ne 'AlreadyPaired')) { "
        + "  $res = Await ($d.Pairing.PairAsync()) ([Windows.Devices.Enumeration.DevicePairingResult]); "
        + "}; "
        + "$ok = ($res.Status -eq 'Paired' -or $res.Status -eq 'AlreadyPaired'); "
        + "if (-not $ok) { Start-Process 'ms-settings:bluetooth' }; "
        + "[PSCustomObject]@{ Name=$d.Name; Paired=$ok; Status=[string]$res.Status } | ConvertTo-Json -Compress"
    )
    proc = _run_powershell(ps, timeout=30)
    if proc.returncode != 0 or not proc.stdout.strip():
        msg = proc.stderr.strip() or "Pairing failed."
        if user_id is not None:
            actuator_log.record(user_id, "bluetooth", "pair", {"id": device_id}, source, False, msg)
        raise BluetoothClassicError(msg)
    data = json.loads(proc.stdout.strip())
    ok = bool(data.get("Paired"))
    name = str(data.get("Name") or device_id)
    status = str(data.get("Status") or "Unknown")
    if user_id is not None:
        actuator_log.record(user_id, "bluetooth", "pair", {"id": device_id, "name": name}, source, ok, f"Pair {name}: {status}")
    return {"name": name, "paired": ok, "status": status}


async def pair_device(device_id: str, user_id: int | None = None, source: actuator_log.Source = "user") -> dict[str, Any]:
    return await asyncio.to_thread(pair_device_sync, device_id, user_id, source)


def unpair_device_sync(device_id: str, user_id: int | None = None, source: actuator_log.Source = "user") -> dict[str, Any]:
    """Unpair a Bluetooth device by its WinRT DeviceInformation.Id."""
    if sys.platform != "win32":
        raise BluetoothClassicError("Bluetooth unpairing is supported on Windows.")
    ps = (
        _WINRT_PREAMBLE
        + f"$d = Await ([Windows.Devices.Enumeration.DeviceInformation]::CreateFromIdAsync({_ps_quote(device_id)})) ([Windows.Devices.Enumeration.DeviceInformation]); "
        + "if ($null -eq $d) { throw 'Device not found' }; "
        + "$res = Await ($d.Pairing.UnpairAsync()) ([Windows.Devices.Enumeration.DeviceUnpairingResult]); "
        + "[PSCustomObject]@{ Name=$d.Name; Status=[string]$res.Status } | ConvertTo-Json -Compress"
    )
    proc = _run_powershell(ps, timeout=20)
    if proc.returncode != 0 or not proc.stdout.strip():
        raise BluetoothClassicError(proc.stderr.strip() or "Unpair failed.")
    data = json.loads(proc.stdout.strip())
    name = str(data.get("Name") or device_id)
    status = str(data.get("Status") or "Unknown")
    if user_id is not None:
        actuator_log.record(user_id, "bluetooth", "unpair", {"id": device_id, "name": name}, source, True, f"Unpair {name}: {status}")
    return {"name": name, "status": status}


async def unpair_device(device_id: str, user_id: int | None = None, source: actuator_log.Source = "user") -> dict[str, Any]:
    return await asyncio.to_thread(unpair_device_sync, device_id, user_id, source)


def list_audio_outputs_sync() -> list[dict[str, Any]]:
    """List active Windows audio playback endpoints (including Bluetooth speakers/headsets)."""
    if sys.platform != "win32":
        return []
    ps = (
        _WINRT_PREAMBLE
        + "$null = [Windows.Media.Devices.MediaDevice, Windows.Media.Devices, ContentType=WindowsRuntime]; "
        + "$sel = [Windows.Media.Devices.MediaDevice]::GetAudioRenderSelector(); "
        + "$defId = [Windows.Media.Devices.MediaDevice]::GetDefaultAudioRenderId([Windows.Media.Devices.AudioDeviceRole]::Default); "
        + "$col = Await ([Windows.Devices.Enumeration.DeviceInformation]::FindAllAsync($sel)) ([Windows.Devices.Enumeration.DeviceInformationCollection]); "
        + "$out = @(); "
        + "foreach ($d in $col) { if ($d.IsEnabled) { $out += [PSCustomObject]@{ Id=$d.Id; Name=$d.Name; IsDefault=($d.Id -eq $defId) } } }; "
        + "$out | ConvertTo-Json -Compress"
    )
    proc = _run_powershell(ps, timeout=15)
    if proc.returncode != 0 or not proc.stdout.strip():
        return []
    raw = json.loads(proc.stdout.strip())
    items = raw if isinstance(raw, list) else [raw]
    return [
        {
            "id": str(item["Id"]),
            "name": str(item["Name"]),
            "is_default": bool(item.get("IsDefault")),
            "is_bluetooth": "bluetooth" in str(item["Name"]).lower() or "bthhf" in str(item["Id"]).lower() or "bthenum" in str(item["Id"]).lower() or "freebuds" in str(item["Name"]).lower() or "airpods" in str(item["Name"]).lower(),
        }
        for item in items
        if isinstance(item, dict) and item.get("Id")
    ]


async def list_audio_outputs() -> list[dict[str, Any]]:
    return await asyncio.to_thread(list_audio_outputs_sync)


_CORE_AUDIO_CS = r"""
using System;
using System.Runtime.InteropServices;

[Guid("f8679f50-850a-41cf-9c72-430f290290c8"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
interface IPolicyConfig {
    int GetMixFormat(string a, IntPtr b);
    int GetDeviceFormat(string a, int b, IntPtr c);
    int ResetDeviceFormat(string a);
    int SetDeviceFormat(string a, IntPtr b, IntPtr c);
    int GetProcessingPeriod(string a, int b, IntPtr c, IntPtr d);
    int SetProcessingPeriod(string a, IntPtr b);
    int GetShareMode(string a, IntPtr b);
    int SetShareMode(string a, IntPtr b);
    int GetPropertyValue(string a, IntPtr b, IntPtr c);
    int SetPropertyValue(string a, IntPtr b, IntPtr c);
    int SetDefaultEndpoint(string wszDeviceId, int eRole);
    int SetEndpointVisibility(string a, int b);
}

[ComImport, Guid("870af99c-171d-4f9e-af0d-e63df40c2bc9")]
class PolicyConfigClient {}

public static class XoneAudioSwitch {
    public static void SetDefault(string deviceId) {
        var cfg = (IPolicyConfig)new PolicyConfigClient();
        Marshal.ThrowExceptionForHR(cfg.SetDefaultEndpoint(deviceId, 0));
        Marshal.ThrowExceptionForHR(cfg.SetDefaultEndpoint(deviceId, 1));
        Marshal.ThrowExceptionForHR(cfg.SetDefaultEndpoint(deviceId, 2));
    }
}
"""


def set_default_audio_output_sync(
    target: str, user_id: int | None = None, source: actuator_log.Source = "user"
) -> dict[str, Any]:
    """Switch the Windows default audio playback device by endpoint ID or partial name."""
    if sys.platform != "win32":
        raise BluetoothClassicError("Audio output switching is supported on Windows.")
    outputs = list_audio_outputs_sync()
    match = next((o for o in outputs if o["id"] == target), None)
    if match is None:
        needle = target.strip().lower()
        match = next((o for o in outputs if needle and needle in o["name"].lower()), None)
    if match is None:
        raise BluetoothClassicError(f"Audio output '{target}' not found.")

    # WinRT audio IDs wrap the MMDevice endpoint ID inside `{0.0.0.00000000}.{guid}`; extract the MMDevice ID if present.
    m = re.search(r"(\{0\.0\.0\.00000000\}\.\{[0-9a-fA-F-]+\})", match["id"])
    mm_id = m.group(1) if m else match["id"]

    ps = f"Add-Type -TypeDefinition {_ps_quote(_CORE_AUDIO_CS)}; [XoneAudioSwitch]::SetDefault({_ps_quote(mm_id)})"
    proc = _run_powershell(ps, timeout=15)
    if proc.returncode != 0:
        msg = proc.stderr.strip() or "Failed to switch audio output."
        if user_id is not None:
            actuator_log.record(user_id, "bluetooth", "audio_output", {"name": match["name"]}, source, False, msg)
        raise BluetoothClassicError(msg)
    if user_id is not None:
        actuator_log.record(user_id, "bluetooth", "audio_output", {"name": match["name"]}, source, True, f"Audio output -> {match['name']}")
    return {"name": match["name"], "id": match["id"]}


async def set_default_audio_output(
    target: str, user_id: int | None = None, source: actuator_log.Source = "user"
) -> dict[str, Any]:
    return await asyncio.to_thread(set_default_audio_output_sync, target, user_id, source)


def send_file_sync(file_path: str, user_id: int | None = None, source: actuator_log.Source = "user") -> str:
    """Open Windows Bluetooth File Transfer (fsquirt.exe) to send a file."""
    if sys.platform != "win32":
        raise BluetoothClassicError("Bluetooth file transfer is supported on Windows.")
    target = Path(file_path).expanduser().resolve()
    if not target.is_file():
        raise BluetoothClassicError(f"File not found: {target}")
    fsquirt = Path(r"C:\Windows\System32\fsquirt.exe")
    if not fsquirt.is_file():
        raise BluetoothClassicError("Windows Bluetooth File Transfer (fsquirt.exe) is not available.")
    subprocess.Popen([str(fsquirt), "-send", str(target)])
    msg = f"Opened Bluetooth File Transfer to send {target.name}."
    if user_id is not None:
        actuator_log.record(user_id, "bluetooth", "send_file", {"path": str(target)}, source, True, msg)
    return msg


async def send_file(file_path: str, user_id: int | None = None, source: actuator_log.Source = "user") -> str:
    return await asyncio.to_thread(send_file_sync, file_path, user_id, source)


def receive_file_sync(user_id: int | None = None, source: actuator_log.Source = "user") -> str:
    """Open Windows Bluetooth File Transfer (fsquirt.exe) in receive mode."""
    if sys.platform != "win32":
        raise BluetoothClassicError("Bluetooth file transfer is supported on Windows.")
    fsquirt = Path(r"C:\Windows\System32\fsquirt.exe")
    if not fsquirt.is_file():
        raise BluetoothClassicError("Windows Bluetooth File Transfer (fsquirt.exe) is not available.")
    subprocess.Popen([str(fsquirt), "-receive"])
    msg = "Opened Bluetooth File Transfer to receive a file."
    if user_id is not None:
        actuator_log.record(user_id, "bluetooth", "receive_file", {}, source, True, msg)
    return msg


async def receive_file(user_id: int | None = None, source: actuator_log.Source = "user") -> str:
    return await asyncio.to_thread(receive_file_sync, user_id, source)


def to_dict(dev: BluetoothDeviceInfo) -> dict[str, Any]:
    return asdict(dev)
