"""The Android actuator: control a phone plugged in by USB with USB debugging (ADB).

A fixed set of actions, each with a risk level (ACTIONS); there is deliberately no way to
run an arbitrary shell command, install or uninstall apps. Low-risk actions (media keys,
volume, waking or locking the screen, opening a link, opening the dialer with a number —
the user still presses Call — a screenshot, sending a file to Download) run directly;
rebooting the phone always needs the user's Allow click. Everything is logged.

`adb shell` joins its arguments into one command line for the phone's shell, so every
value that reaches it is validated first and then shell-quoted.
"""

from __future__ import annotations

import re
import shlex
import subprocess
import time
from pathlib import Path
from typing import Any, Literal

from . import actuator_log
from .paths import data_dir, user_scope
from .usb_bridge import find_adb_executable, list_adb_devices_sync

Risk = Literal["low", "power"]

_KEYS = {
    "wake": "KEYCODE_WAKEUP",
    "lock": "KEYCODE_SLEEP",
    "play_pause": "KEYCODE_MEDIA_PLAY_PAUSE",
    "next_track": "KEYCODE_MEDIA_NEXT",
    "previous_track": "KEYCODE_MEDIA_PREVIOUS",
    "volume_up": "KEYCODE_VOLUME_UP",
    "volume_down": "KEYCODE_VOLUME_DOWN",
    "mute": "KEYCODE_VOLUME_MUTE",
}

ACTIONS: dict[str, tuple[Risk, str]] = {
    "wake": ("low", "Wake the phone's screen"),
    "lock": ("low", "Turn the phone's screen off (lock)"),
    "play_pause": ("low", "Play or pause media on the phone"),
    "next_track": ("low", "Next track"),
    "previous_track": ("low", "Previous track"),
    "volume_up": ("low", "Phone volume up one step"),
    "volume_down": ("low", "Phone volume down one step"),
    "mute": ("low", "Mute the phone"),
    "open_url": ("low", "Open a web link on the phone (value: http/https URL)"),
    "dial": ("low", "Open the phone's dialer with a number filled in; the user presses Call (value: number)"),
    "screenshot": ("low", "Take a screenshot of the phone and save it on this PC"),
    "send_file": ("low", "Copy a file from this PC to the phone's Download folder (value: file path)"),
    "reboot": ("power", "Restart the phone"),
}

_TIMEOUT_S = 20
_PHONE_NUMBER = re.compile(r"\+?[0-9*#][0-9*# -]{0,30}")
_MAX_SEND_BYTES = 200 * 1024 * 1024


class AndroidError(RuntimeError):
    pass


def _adb() -> str:
    adb = find_adb_executable()
    if not adb:
        raise AndroidError("ADB isn't installed. Install Android Platform Tools (or Android Studio).")
    return adb


def resolve_serial(serial: str | None) -> str:
    """The connected, authorized phone to use: the one named, or the only one plugged in."""
    ready = [d for d in list_adb_devices_sync() if d.state == "device"]
    if serial:
        if not any(d.serial == serial for d in ready):
            raise AndroidError(f"Phone '{serial}' isn't connected (or USB debugging isn't allowed on it).")
        return serial
    if not ready:
        raise AndroidError("No phone connected. Plug it in by USB, turn on USB debugging and allow this PC.")
    if len(ready) > 1:
        raise AndroidError("More than one phone is connected; say which (serial from android_status).")
    return ready[0].serial


def _run(serial: str, args: list[str], timeout: int = _TIMEOUT_S) -> str:
    proc = subprocess.run(
        [_adb(), "-s", serial, *args],
        capture_output=True,
        text=True,
        timeout=timeout,
        creationflags=getattr(subprocess, "CREATE_NO_WINDOW", 0),
    )
    if proc.returncode != 0:
        raise AndroidError((proc.stderr or proc.stdout or "adb failed").strip())
    return proc.stdout


def _shell(serial: str, *words: str) -> str:
    return _run(serial, ["shell", " ".join(shlex.quote(w) for w in words)])


def _shots_dir(user_id: int | None) -> Path:
    d = data_dir() / "android" / user_scope(user_id)
    d.mkdir(parents=True, exist_ok=True)
    return d


def status(serial: str) -> dict[str, Any]:
    model = _shell(serial, "getprop", "ro.product.model").strip()
    version = _shell(serial, "getprop", "ro.build.version.release").strip()
    battery: int | None = None
    charging = False
    for line in _shell(serial, "dumpsys", "battery").splitlines():
        key, _, val = line.strip().partition(":")
        if key == "level":
            battery = int(val.strip()) if val.strip().isdigit() else None
        elif key in ("AC powered", "USB powered", "Wireless powered") and val.strip() == "true":
            charging = True
    return {"serial": serial, "model": model, "android": version, "battery": battery, "charging": charging}


def perform(user_id: int | None, serial: str, action: str, value: Any = None) -> str:
    if action not in ACTIONS:
        raise AndroidError(f"Unknown action '{action}'. Use one of: {', '.join(ACTIONS)}.")
    if action in _KEYS:
        _shell(serial, "input", "keyevent", _KEYS[action])
        return {"wake": "Woke the phone's screen.", "lock": "Turned the phone's screen off."}.get(action, f"Pressed {action.replace('_', ' ')} on the phone.")
    if action == "open_url":
        url = str(value or "").strip()
        if not re.fullmatch(r"https?://\S{1,2000}", url):
            raise AndroidError("open_url needs an http:// or https:// link.")
        _shell(serial, "am", "start", "-a", "android.intent.action.VIEW", "-d", url)
        return f"Opened {url} on the phone."
    if action == "dial":
        number = str(value or "").strip()
        if not _PHONE_NUMBER.fullmatch(number):
            raise AndroidError("dial needs a phone number (digits, +, *, #).")
        _shell(serial, "am", "start", "-a", "android.intent.action.DIAL", "-d", "tel:" + re.sub(r"[ -]", "", number))
        return f"Opened the dialer with {number}; press Call on the phone to call."
    if action == "screenshot":
        remote = f"/sdcard/xone_shot_{int(time.time() * 1000)}.png"
        local = _shots_dir(user_id) / Path(remote).name
        _shell(serial, "screencap", "-p", remote)
        try:
            _run(serial, ["pull", remote, str(local)], timeout=60)
        finally:
            try:
                _shell(serial, "rm", "-f", remote)
            except AndroidError:
                pass
        return f"Saved a screenshot of the phone to {local}."
    if action == "send_file":
        path = Path(str(value or "")).expanduser()
        if not path.is_file():
            raise AndroidError(f"File not found: {value}")
        if path.stat().st_size > _MAX_SEND_BYTES:
            raise AndroidError("That file is too big to send (limit 200 MB).")
        _run(serial, ["push", str(path), f"/sdcard/Download/{path.name}"], timeout=300)
        return f"Sent {path.name} to the phone's Download folder."
    if action == "reboot":
        _run(serial, ["reboot"])
        return "The phone is restarting."
    raise AndroidError(f"Action '{action}' isn't implemented.")


def perform_logged(user_id: int, serial: str | None, action: str, value: Any, source: actuator_log.Source) -> str:
    """resolve_serial + perform + an actuator-log entry. Raises AndroidError on failure."""
    try:
        target = resolve_serial(serial)
        result = perform(user_id, target, action, value)
    except AndroidError as exc:
        actuator_log.record(user_id, "android", action, {"serial": serial, "value": value}, source, False, str(exc))
        raise
    except Exception as exc:  # noqa: BLE001 - adb timeouts and the like, in words
        actuator_log.record(user_id, "android", action, {"serial": serial, "value": value}, source, False, str(exc))
        raise AndroidError(str(exc)) from exc
    actuator_log.record(user_id, "android", action, {"serial": target, "value": value}, source, True, result)
    return result


# --- Over Wi-Fi (Android 11+ "Wireless debugging") ---
#
# Pair once with the 6-digit code from Developer options > Wireless debugging > "Pair device
# with pairing code" (a pairing ip:port and code), then connect to the phone's wireless
# debugging ip:port. After that the phone shows up in ADB as "ip:port" and every action above
# works without a cable.

_HOST = re.compile(r"(?:\d{1,3}\.){3}\d{1,3}|\[[0-9a-fA-F:]+\]|[A-Za-z0-9][A-Za-z0-9.-]{0,252}")


def _endpoint(host: str, port: Any) -> str:
    host = str(host or "").strip()
    if not _HOST.fullmatch(host):
        raise AndroidError(f"'{host}' isn't an IP address or host name.")
    try:
        port_n = int(port)
    except (TypeError, ValueError) as exc:
        raise AndroidError(f"'{port}' isn't a port number.") from exc
    if not 1 <= port_n <= 65535:
        raise AndroidError(f"'{port}' isn't a port number.")
    return f"{host}:{port_n}"


def _adb_global(args: list[str], timeout: int = _TIMEOUT_S) -> str:
    proc = subprocess.run(
        [_adb(), *args],
        capture_output=True,
        text=True,
        timeout=timeout,
        creationflags=getattr(subprocess, "CREATE_NO_WINDOW", 0),
    )
    out = (proc.stdout or "") + (proc.stderr or "")
    if proc.returncode != 0:
        raise AndroidError(out.strip() or "adb failed")
    return out.strip()


def pair_wifi(host: str, port: Any, code: str) -> str:
    code = str(code or "").strip()
    if not re.fullmatch(r"\d{6}", code):
        raise AndroidError("The pairing code is the 6 digits shown on the phone.")
    out = _adb_global(["pair", _endpoint(host, port), code], timeout=30)
    if "success" not in out.lower():
        raise AndroidError(out or "Pairing failed. Check the code and that the phone shows the pairing dialog.")
    return "Paired with the phone. Now connect to the IP address and port shown under Wireless debugging."


def connect_wifi(host: str, port: Any) -> str:
    endpoint = _endpoint(host, port)
    out = _adb_global(["connect", endpoint], timeout=20)
    if "connected to" not in out.lower():
        raise AndroidError(out or f"Couldn't connect to {endpoint}.")
    return f"Connected to the phone over Wi-Fi ({endpoint})."


def disconnect_wifi(serial: str) -> str:
    if not is_wifi(serial):
        raise AndroidError("Only phones connected over Wi-Fi can be disconnected here.")
    _adb_global(["disconnect", serial])
    return f"Disconnected {serial}."


def is_wifi(serial: str) -> bool:
    return ":" in serial or "._adb-tls-connect" in serial


def wifi_logged(user_id: int, action: str, fn: Any, *args: Any) -> str:
    """Run one of the Wi-Fi helpers and log it (codes are never logged)."""
    value = {"endpoint": f"{args[0]}:{args[1]}" if len(args) >= 2 else args[0]}
    try:
        result = fn(*args)
    except AndroidError as exc:
        actuator_log.record(user_id, "android", action, value, "user", False, str(exc))
        raise
    actuator_log.record(user_id, "android", action, value, "user", True, result)
    return result
