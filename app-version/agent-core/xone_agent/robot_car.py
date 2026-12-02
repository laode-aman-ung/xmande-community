"""Robot car kits: an ESP32/Arduino car driven by short text commands.

Two links:

- ``serial``: a USB cable or a Bluetooth module (HC-05/HC-06) paired in Windows, which
  shows up as a COM port. The common "Bluetooth RC car" apps send one letter per command:
  F (forward), B (back), L (left), R (right), S (stop) — the defaults here;
- ``http``: an ESP32 car that serves a web page on Wi-Fi. Its address has a ``{cmd}``
  placeholder, e.g. ``http://192.168.4.1/?State={cmd}``. Only addresses on the local
  network are accepted: a car kit lives on your Wi-Fi, never on the internet.

A drive sends the direction, waits (at most MAX_DRIVE_S), then always sends stop — also
when it's cancelled or fails. Blocking serial work runs in a thread (see robots.py).
"""

from __future__ import annotations

import asyncio
import ipaddress
import threading
import time
from typing import Any
from urllib.parse import quote, urlparse

import httpx

from . import robot_servo

MAX_DRIVE_S = 5.0
DEFAULT_COMMANDS = {"forward": "F", "backward": "B", "left": "L", "right": "R", "stop": "S"}
DRIVE_COMMANDS = ("forward", "backward", "left", "right")

# Tests swap this for a fake transport.
http_transport: httpx.AsyncBaseTransport | None = None


def check_url(raw: str) -> str:
    url = str(raw or "").strip()
    if "{cmd}" not in url:
        raise ValueError("The car's address needs a {cmd} placeholder, e.g. http://192.168.4.1/?State={cmd}.")
    parsed = urlparse(url.replace("{cmd}", "x"))
    if parsed.scheme not in ("http", "https") or not parsed.hostname:
        raise ValueError(f"'{url}' isn't a web address (expected e.g. http://192.168.4.1/?State={{cmd}}).")
    host = parsed.hostname
    try:
        ip = ipaddress.ip_address(host)
        local = ip.is_private or ip.is_link_local or ip.is_loopback
    except ValueError:
        local = host.endswith(".local") or host == "localhost" or "." not in host
    if not local:
        raise ValueError("A car kit's address must be on your local network (e.g. 192.168.x.x or name.local).")
    return url


def _payload(commands: dict[str, str], command: str, newline: bool) -> str:
    return commands[command] + ("\n" if newline else "")


# --- Serial (blocking, in a thread) ---

def drive_serial(port: str, baud_rate: int, commands: dict[str, str], newline: bool, command: str, seconds: float, cancel: threading.Event) -> str:
    io = robot_servo.open_serial(port, baud_rate, 0.05)
    try:
        io.write(_payload(commands, command, newline).encode("utf-8"))
        if command == "stop" or command not in DRIVE_COMMANDS:
            return "sent"
        end = time.monotonic() + max(0.0, min(MAX_DRIVE_S, seconds))
        while time.monotonic() < end and not cancel.is_set():
            time.sleep(0.02)
        return "stopped" if cancel.is_set() else f"drove for {min(MAX_DRIVE_S, seconds):g} s"
    finally:
        if command in DRIVE_COMMANDS:
            io.write(_payload(commands, "stop", newline).encode("utf-8"))
        io.close()


def send_serial(port: str, baud_rate: int, commands: dict[str, str], newline: bool, command: str) -> None:
    io = robot_servo.open_serial(port, baud_rate, 0.05)
    try:
        io.write(_payload(commands, command, newline).encode("utf-8"))
    finally:
        io.close()


# --- HTTP (async) ---

async def send_http(url: str, commands: dict[str, str], command: str) -> None:
    target = url.replace("{cmd}", quote(commands[command], safe=""))
    async with httpx.AsyncClient(timeout=3.0, transport=http_transport) as client:
        try:
            res = await client.get(target)
        except httpx.HTTPError as exc:
            raise RuntimeError(f"Can't reach the car at {urlparse(target).hostname}. Is this PC on the car's Wi-Fi?") from exc
        if res.status_code >= 400:
            raise RuntimeError(f"The car answered {res.status_code}.")


async def drive_http(url: str, commands: dict[str, str], command: str, seconds: float) -> str:
    await send_http(url, commands, command)
    if command not in DRIVE_COMMANDS:
        return "sent"
    try:
        await asyncio.sleep(max(0.0, min(MAX_DRIVE_S, seconds)))
    finally:
        await asyncio.shield(send_http(url, commands, "stop"))
    return f"drove for {min(MAX_DRIVE_S, seconds):g} s"


def clean_commands(commands: dict[str, Any] | None) -> dict[str, str]:
    """Defaults F/B/L/R/S, overridden by the user's; stop is required."""
    out = dict(DEFAULT_COMMANDS)
    for key, payload in (commands or {}).items():
        k = str(key).strip().lower().replace(" ", "_")[:30]
        p = str(payload)
        if not k or not p or len(p) > 64:
            raise ValueError(f"Command '{key}' needs a short text to send (up to 64 characters).")
        out[k] = p
    if not out.get("stop"):
        raise ValueError("A car needs a stop command.")
    return out
