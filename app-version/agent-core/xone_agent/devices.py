"""Local hardware actuator helpers: printers and WIA scanners (including MFP printer-scanners)."""

from __future__ import annotations

import asyncio
import base64
import json
import os
import subprocess
import sys
import time
from dataclasses import dataclass
from pathlib import Path

from .paths import data_dir, user_scope


@dataclass
class PrinterInfo:
    name: str
    driver_name: str
    port_name: str
    is_default: bool
    status: str


@dataclass
class ScannerInfo:
    device_id: str
    name: str
    manufacturer: str


@dataclass
class ScanResult:
    path: str
    filename: str
    data_url: str


def scans_dir(user_id: int | None) -> Path:
    """Each XMANDE user's scans in their own folder: scanned pages are often personal papers."""
    d = data_dir() / "scans" / user_scope(user_id)
    d.mkdir(parents=True, exist_ok=True)
    return d


# What "print" may open. Windows prints by running a file type's Print verb, so anything
# else (scripts, shortcuts, executables) is refused rather than handed to the shell.
PRINTABLE_SUFFIXES = frozenset(
    {
        ".pdf", ".png", ".jpg", ".jpeg", ".bmp", ".gif", ".tif", ".tiff", ".webp",
        ".txt", ".md", ".log", ".csv", ".json",
        ".doc", ".docx", ".odt", ".rtf", ".xls", ".xlsx", ".ods", ".ppt", ".pptx", ".odp",
    }
)


def _run_powershell(script: str, timeout: int = 30) -> subprocess.CompletedProcess[str]:
    if sys.platform != "win32":
        raise RuntimeError("Hardware printer/scanner enumeration via WIA/Spooler is currently supported on Windows.")
    return subprocess.run(
        ["powershell", "-NoProfile", "-NonInteractive", "-Command", script],
        capture_output=True,
        text=True,
        timeout=timeout,
    )


def list_printers_sync() -> list[PrinterInfo]:
    """List installed printers from the Windows print spooler."""
    if sys.platform != "win32":
        return []
    ps = (
        "Get-CimInstance Win32_Printer | "
        "Select-Object Name, DriverName, PortName, Default, PrinterStatus | "
        "ConvertTo-Json -Compress"
    )
    proc = _run_powershell(ps, timeout=15)
    if proc.returncode != 0 or not proc.stdout.strip():
        return []
    raw = json.loads(proc.stdout)
    items = raw if isinstance(raw, list) else [raw]
    out: list[PrinterInfo] = []
    for item in items:
        if not isinstance(item, dict) or not item.get("Name"):
            continue
        out.append(
            PrinterInfo(
                name=str(item["Name"]),
                driver_name=str(item.get("DriverName") or ""),
                port_name=str(item.get("PortName") or ""),
                is_default=bool(item.get("Default", False)),
                status=str(item.get("PrinterStatus") or "unknown"),
            )
        )
    return out


async def list_printers() -> list[PrinterInfo]:
    return await asyncio.to_thread(list_printers_sync)


def print_file_sync(file_path: str, printer_name: str | None = None) -> str:
    """Send a local file to a printer via the Windows print spooler."""
    target = Path(file_path).expanduser().resolve()
    if not target.is_file():
        raise FileNotFoundError(f"File not found: {file_path}")
    if target.suffix.lower() not in PRINTABLE_SUFFIXES:
        raise ValueError(f"XMANDE only prints documents and images, not '{target.suffix or target.name}' files.")
    if sys.platform != "win32":
        raise RuntimeError("Direct file printing is currently supported on Windows.")

    escaped_path = str(target).replace("'", "''")
    if target.suffix.lower() in {".txt", ".md", ".log", ".csv", ".json"}:
        if printer_name:
            escaped_printer = printer_name.replace("'", "''")
            ps = f"Get-Content -LiteralPath '{escaped_path}' -Raw | Out-Printer -Name '{escaped_printer}'"
        else:
            ps = f"Get-Content -LiteralPath '{escaped_path}' -Raw | Out-Printer"
    elif printer_name:
        escaped_printer = printer_name.replace("'", "''")
        ps = f"Start-Process -FilePath '{escaped_path}' -Verb PrintTo -ArgumentList '\"{escaped_printer}\"' -WindowStyle Hidden"
    else:
        ps = f"Start-Process -FilePath '{escaped_path}' -Verb Print -WindowStyle Hidden"

    proc = _run_powershell(ps, timeout=30)
    if proc.returncode != 0:
        raise RuntimeError(proc.stderr.strip() or f"Print command failed with exit code {proc.returncode}")
    return f"Sent '{target.name}' to printer{f' ({printer_name})' if printer_name else ''}."


async def print_file(file_path: str, printer_name: str | None = None) -> str:
    return await asyncio.to_thread(print_file_sync, file_path, printer_name)


def list_scanners_sync() -> list[ScannerInfo]:
    """Discover WIA-compatible scanners (including All-in-One printer/scanners)."""
    if sys.platform != "win32":
        return []
    ps = (
        "$dm = New-Object -ComObject WIA.DeviceManager; "
        "$list = @(); "
        "foreach ($d in $dm.DeviceInfos) { "
        "  if ($d.Type -eq 1) { "
        "    $name = ''; $mfg = ''; "
        "    try { $name = $d.Properties('Name').Value } catch {} "
        "    try { $mfg = $d.Properties('Manufacturer').Value } catch {} "
        "    $list += [PSCustomObject]@{ DeviceID = $d.DeviceID; Name = $name; Manufacturer = $mfg } "
        "  } "
        "}; "
        "$list | ConvertTo-Json -Compress"
    )
    proc = _run_powershell(ps, timeout=15)
    if proc.returncode != 0 or not proc.stdout.strip():
        return []
    raw = json.loads(proc.stdout)
    items = raw if isinstance(raw, list) else [raw]
    out: list[ScannerInfo] = []
    for item in items:
        if not isinstance(item, dict) or not item.get("DeviceID"):
            continue
        out.append(
            ScannerInfo(
                device_id=str(item["DeviceID"]),
                name=str(item.get("Name") or "WIA Scanner"),
                manufacturer=str(item.get("Manufacturer") or ""),
            )
        )
    return out


async def list_scanners() -> list[ScannerInfo]:
    return await asyncio.to_thread(list_scanners_sync)


def scan_from_wia_sync(user_id: int | None, device_id: str | None = None) -> ScanResult:
    """Trigger a scan from a WIA scanner (or the first available WIA scanner) and return PNG data."""
    if sys.platform != "win32":
        raise RuntimeError("WIA scanning is currently supported on Windows.")

    ts = int(time.time() * 1000)
    out_path = scans_dir(user_id) / f"scan_{ts}.png"
    escaped_out = str(out_path).replace("'", "''")
    escaped_id = (device_id or "").replace("'", "''")

    # WIA FormatID for PNG: {B96B3CAF-0728-11D3-9D7B-0000F81EF32E}
    # Fallback to BMP/default Transfer() if PNG format isn't supported directly by the driver.
    ps = f"""
$dm = New-Object -ComObject WIA.DeviceManager
$target = $null
foreach ($d in $dm.DeviceInfos) {{
  if ($d.Type -eq 1) {{
    if ('{escaped_id}' -eq '' -or $d.DeviceID -eq '{escaped_id}') {{
      $target = $d
      break
    }}
  }}
}}
if ($null -eq $target) {{
  throw 'No WIA scanner found. Ensure your printer/scanner is powered on and connected.'
}}
$dev = $target.Connect()
$item = $dev.Items(1)
$pngFmt = '{{B96B3CAF-0728-11D3-9D7B-0000F81EF32E}}'
$img = $null
try {{
  $img = $item.Transfer($pngFmt)
}} catch {{
  $img = $item.Transfer()
}}
if (Test-Path '{escaped_out}') {{ Remove-Item -LiteralPath '{escaped_out}' -Force }}
$img.SaveFile('{escaped_out}')
"""
    proc = _run_powershell(ps, timeout=90)
    if proc.returncode != 0 or not out_path.is_file():
        err = proc.stderr.strip() or proc.stdout.strip() or "WIA scan failed"
        raise RuntimeError(err)

    raw_bytes = out_path.read_bytes()
    b64 = base64.b64encode(raw_bytes).decode("ascii")
    return ScanResult(
        path=str(out_path),
        filename=out_path.name,
        data_url=f"data:image/png;base64,{b64}",
    )


async def scan_from_wia(user_id: int | None, device_id: str | None = None) -> ScanResult:
    return await asyncio.to_thread(scan_from_wia_sync, user_id, device_id)
