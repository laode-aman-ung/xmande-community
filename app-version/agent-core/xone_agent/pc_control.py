"""The "This PC" actuator: volume, media keys, screen, lock and power on this Windows PC.

Actions come in two risk levels (see ACTIONS). Low-risk ones are easy to undo and run
directly; power actions (sleep, restart, shutdown, sign out) end what the user is doing,
so the Assistant can only request them through an Allow card, and restart/shutdown
start with a 60-second countdown that `cancel_shutdown` (or `shutdown /a`) stops.
Every action is written to the user's actuator log.
"""

from __future__ import annotations

import ctypes
import subprocess
import sys
from typing import Any, Literal

from . import actuator_log
from .actuator_log import read_log  # noqa: F401 - kept importable from here

Risk = Literal["low", "power"]

ACTIONS: dict[str, tuple[Risk, str]] = {
    "set_volume": ("low", "Set the volume to a percentage (value 0-100)"),
    "change_volume": ("low", "Turn the volume up or down by some percent (value -100..100)"),
    "mute": ("low", "Mute the sound"),
    "unmute": ("low", "Unmute the sound"),
    "play_pause": ("low", "Play or pause media"),
    "next_track": ("low", "Next track"),
    "previous_track": ("low", "Previous track"),
    "set_brightness": ("low", "Set screen brightness (value 0-100; built-in laptop screens only)"),
    "screen_off": ("low", "Turn the screen off (moving the mouse turns it back on)"),
    "lock": ("low", "Lock the PC (the user signs back in)"),
    "cancel_shutdown": ("low", "Cancel a pending restart or shutdown"),
    "sleep": ("power", "Put the PC to sleep"),
    "restart": ("power", "Restart the PC in 60 seconds"),
    "shutdown": ("power", "Shut the PC down in 60 seconds"),
    "sign_out": ("power", "Sign out of Windows (unsaved work in other apps is lost)"),
}
POWER_COUNTDOWN_S = 60

_VK = {"play_pause": 0xB3, "next_track": 0xB0, "previous_track": 0xB1}
_KEYEVENTF_KEYUP = 0x0002


class PcControlError(RuntimeError):
    pass


def _require_windows() -> None:
    if sys.platform != "win32":
        raise PcControlError("This PC controls are only available on Windows.")


def _endpoint_volume() -> Any:
    import comtypes  # COM must be initialized on each thread that talks to the audio API
    from pycaw.pycaw import AudioUtilities

    comtypes.CoInitialize()
    return AudioUtilities.GetSpeakers().EndpointVolume


def _press(vk: int) -> None:
    user32 = ctypes.windll.user32  # type: ignore[attr-defined]
    user32.keybd_event(vk, 0, 0, 0)
    user32.keybd_event(vk, 0, _KEYEVENTF_KEYUP, 0)


def _percent(value: Any, low: int = 0, high: int = 100) -> int:
    try:
        number = round(float(value))
    except (TypeError, ValueError) as exc:
        raise PcControlError(f"Expected a number, got {value!r}.") from exc
    return max(low, min(high, number))


def _run(args: list[str]) -> None:
    proc = subprocess.run(args, capture_output=True, text=True, timeout=20, creationflags=getattr(subprocess, "CREATE_NO_WINDOW", 0))
    if proc.returncode != 0:
        raise PcControlError((proc.stderr or proc.stdout or f"{args[0]} failed").strip())


def status() -> dict[str, Any]:
    """Volume, mute and battery right now."""
    _require_windows()
    out: dict[str, Any] = {}
    try:
        vol = _endpoint_volume()
        out["volume"] = round(vol.GetMasterVolumeLevelScalar() * 100)
        out["muted"] = bool(vol.GetMute())
    except Exception:  # noqa: BLE001 - no audio device: leave it out
        out["volume"] = None
        out["muted"] = None

    class _PowerStatus(ctypes.Structure):
        _fields_ = [
            ("ACLineStatus", ctypes.c_byte),
            ("BatteryFlag", ctypes.c_byte),
            ("BatteryLifePercent", ctypes.c_byte),
            ("SystemStatusFlag", ctypes.c_byte),
            ("BatteryLifeTime", ctypes.c_ulong),
            ("BatteryFullLifeTime", ctypes.c_ulong),
        ]

    ps = _PowerStatus()
    if ctypes.windll.kernel32.GetSystemPowerStatus(ctypes.byref(ps)):  # type: ignore[attr-defined]
        pct = ps.BatteryLifePercent & 0xFF
        out["battery"] = None if pct == 255 or (ps.BatteryFlag & 0xFF) == 128 else pct
        out["plugged_in"] = (ps.ACLineStatus & 0xFF) == 1
    return out


def perform(action: str, value: Any = None) -> str:
    """Do one action; returns what happened, in words."""
    _require_windows()
    if action not in ACTIONS:
        raise PcControlError(f"Unknown action '{action}'. Use one of: {', '.join(ACTIONS)}.")
    if action == "set_volume":
        level = _percent(value)
        vol = _endpoint_volume()
        vol.SetMasterVolumeLevelScalar(level / 100, None)
        vol.SetMute(0, None)
        return f"Volume set to {level}%."
    if action == "change_volume":
        vol = _endpoint_volume()
        level = _percent(vol.GetMasterVolumeLevelScalar() * 100 + _percent(value, -100, 100))
        vol.SetMasterVolumeLevelScalar(level / 100, None)
        return f"Volume is now {level}%."
    if action in ("mute", "unmute"):
        _endpoint_volume().SetMute(1 if action == "mute" else 0, None)
        return "Sound muted." if action == "mute" else "Sound unmuted."
    if action in _VK:
        _press(_VK[action])
        return {"play_pause": "Pressed play/pause.", "next_track": "Skipped to the next track.", "previous_track": "Went to the previous track."}[action]
    if action == "set_brightness":
        level = _percent(value)
        try:
            _run(["powershell", "-NoProfile", "-Command",
                  f"(Get-CimInstance -Namespace root/WMI -ClassName WmiMonitorBrightnessMethods -ErrorAction Stop | Select-Object -First 1 | Invoke-CimMethod -MethodName WmiSetBrightness -Arguments @{{Timeout=1;Brightness={level}}}) | Out-Null"])
        except PcControlError as exc:
            raise PcControlError("This screen's brightness can't be set from Windows (usually only laptop screens can).") from exc
        return f"Brightness set to {level}%."
    if action == "screen_off":
        HWND_BROADCAST, WM_SYSCOMMAND, SC_MONITORPOWER = 0xFFFF, 0x0112, 0xF170
        ctypes.windll.user32.PostMessageW(HWND_BROADCAST, WM_SYSCOMMAND, SC_MONITORPOWER, 2)  # type: ignore[attr-defined]
        return "Screen turned off."
    if action == "lock":
        if not ctypes.windll.user32.LockWorkStation():  # type: ignore[attr-defined]
            raise PcControlError("Windows didn't lock the PC.")
        return "PC locked."
    if action == "cancel_shutdown":
        try:
            _run(["shutdown", "/a"])
        except PcControlError:
            return "There was no pending restart or shutdown."
        return "Pending restart/shutdown cancelled."
    if action == "sleep":
        # SetSuspendState(hibernate=False, force=True, disableWakeEvents=False)
        if not ctypes.windll.powrprof.SetSuspendState(False, True, False):  # type: ignore[attr-defined]
            raise PcControlError("Windows didn't go to sleep.")
        return "PC went to sleep."
    if action in ("restart", "shutdown"):
        flag = "/r" if action == "restart" else "/s"
        _run(["shutdown", flag, "/t", str(POWER_COUNTDOWN_S), "/c", f"XMANDE: {action} requested. Run 'shutdown /a' to cancel."])
        return f"{action.capitalize()} in {POWER_COUNTDOWN_S} seconds. Say 'cancel shutdown' to stop it."
    if action == "sign_out":
        _run(["shutdown", "/l"])
        return "Signing out of Windows."
    raise PcControlError(f"Action '{action}' isn't implemented.")


def perform_logged(user_id: int, action: str, value: Any, source: Literal["assistant", "user"]) -> str:
    """perform() plus an actuator-log entry, whether it worked or not. Raises PcControlError on failure."""
    try:
        result = perform(action, value)
    except PcControlError as exc:
        actuator_log.record(user_id, "this_pc", action, value, source, False, str(exc))
        raise
    except Exception as exc:  # noqa: BLE001 - OS/COM errors: logged and reported in words
        actuator_log.record(user_id, "this_pc", action, value, source, False, str(exc))
        raise PcControlError(str(exc)) from exc
    actuator_log.record(user_id, "this_pc", action, value, source, True, result)
    return result
