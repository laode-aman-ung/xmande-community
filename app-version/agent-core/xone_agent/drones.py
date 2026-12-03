"""Drones, per XMANDE user: a DJI/Ryze Tello over its Wi-Fi, or an ArduPilot/PX4 flight
controller over MAVLink (drone_drivers.py).

Safety, because a drone can fall on someone or fly away:

- the Assistant's flying commands (take off, move, turn, climb, return home) wait for the
  user's Allow click every time; land and hover are never gated;
- take off is refused below the drone's minimum battery (default 30 %);
- climbing is refused above the drone's max height (default 10 m, never above 120 m),
  and each move is at most max_move_m (default 2 m, never above 5 m on a Tello / 20 m on MAVLink);
- one flying command at a time per drone; land and hover on a Tello go out at once even while
  another command is running (on MAVLink they wait for the link, a few seconds at most);
- the emergency motor stop (the drone falls) is the user's own button only, never a tool.
"""

from __future__ import annotations

import asyncio
import ipaddress
import json
import re
import threading
from dataclasses import asdict, dataclass
from pathlib import Path
from typing import Any, Literal

from . import actuator_log, drone_drivers
from .drone_drivers import DroneError
from .named_commands import check_name, find_by_ref, slug
from .paths import data_dir, user_scope

Kind = Literal["tello", "mavlink"]
HARD_MAX_ALT_M = 120.0
HARD_MAX_MOVE_M = {"tello": 5.0, "mavlink": 20.0}
MOVES = ("up", "down", "forward", "back", "left", "right")
TURNS = ("turn_left", "turn_right")
FLY_ACTIONS = ("takeoff", *MOVES, *TURNS, "return_home")
SAFE_ACTIONS = ("land", "hover")
_CONN = re.compile(r"^(COM\d{1,3}|(udpin|udpout|udp|tcp|tcpin):[A-Za-z0-9.\-]+:\d{1,5})$", re.IGNORECASE)

_lock = threading.Lock()


@dataclass
class Drone:
    id: str
    name: str
    kind: Kind
    address: str  # tello: its IP; mavlink: COM5, udpin:0.0.0.0:14550, tcp:host:5760
    baud_rate: int = 57600
    max_alt_m: float = 10.0
    max_move_m: float = 2.0
    min_battery: int = 30


def _file(user_id: int | None) -> Path:
    return data_dir() / f"drones_{user_scope(user_id)}.json"


def _load(user_id: int | None) -> list[Drone]:
    path = _file(user_id)
    try:
        raw = json.loads(path.read_text(encoding="utf-8")) if path.is_file() else []
        return [Drone(**item) for item in raw]
    except (ValueError, TypeError):
        return []


def _save(user_id: int | None, drones: list[Drone]) -> None:
    path = _file(user_id)
    tmp = path.with_suffix(".tmp")
    tmp.write_text(json.dumps([asdict(d) for d in drones], ensure_ascii=False, indent=1), encoding="utf-8")
    tmp.replace(path)


def list_drones(user_id: int | None) -> list[Drone]:
    with _lock:
        return sorted(_load(user_id), key=lambda d: d.name.lower())


def find(user_id: int | None, ref: str) -> Drone | None:
    return find_by_ref(list_drones(user_id), ref)


def delete(user_id: int | None, drone_id: str) -> bool:
    with _lock:
        drones = _load(user_id)
        remaining = [d for d in drones if d.id != drone_id]
        if len(remaining) == len(drones):
            return False
        _save(user_id, remaining)
        return True


def upsert(user_id: int | None, data: dict[str, Any], drone_id: str | None = None) -> Drone:
    name = check_name(data.get("name", ""))
    kind = data.get("kind")
    if kind not in ("tello", "mavlink"):
        raise ValueError("A drone is a 'tello' or a 'mavlink' (ArduPilot/PX4) drone.")
    address = str(data.get("address") or ("192.168.10.1" if kind == "tello" else "")).strip()
    if kind == "tello":
        try:
            ipaddress.ip_address(address)
        except ValueError as exc:
            raise ValueError(f"'{address}' isn't an IP address (a Tello is usually 192.168.10.1).") from exc
    elif not _CONN.match(address):
        raise ValueError(f"'{address}' isn't a MAVLink connection (e.g. COM5, udpin:0.0.0.0:14550 or tcp:192.168.1.20:5760).")
    elif address.upper().startswith("COM"):
        address = address.upper()
    baud = int(data.get("baud_rate") or 57600)
    if not 1200 <= baud <= 4_000_000:
        raise ValueError(f"Unsupported baud rate {baud}.")
    drone = Drone(
        slug(drone_id or data.get("id") or "") or slug(name) or "drone",
        name,
        kind,
        address,
        baud,
        max(1.0, min(HARD_MAX_ALT_M, float(data.get("max_alt_m") or 10))),
        max(0.2, min(HARD_MAX_MOVE_M[kind], float(data.get("max_move_m") or 2))),
        max(15, min(90, int(data.get("min_battery") or 30))),
    )
    with _lock:
        _save(user_id, [d for d in _load(user_id) if d.id != drone.id] + [drone])
    return drone


# --- Flying ---

_busy: dict[str, asyncio.Lock] = {}


def _key(user_id: int | None, drone: Drone) -> str:
    return f"{user_scope(user_id)}:{drone.id}"


def _link(drone: Drone) -> Any:
    return drone_drivers.Tello(drone.address) if drone.kind == "tello" else drone_drivers.MavDrone(drone.address, drone.baud_rate)


def _with_link(drone: Drone, fn: Any) -> Any:
    link = _link(drone)
    try:
        return fn(link)
    finally:
        link.close()


def format_status(drone: Drone, st: dict[str, Any]) -> str:
    parts = [f"battery {st['battery']} %" if st.get("battery") is not None else "battery unknown"]
    if st.get("altitude_m") is not None:
        parts.append(f"height {st['altitude_m']} m")
    if st.get("armed") is not None:
        parts.append("motors armed" if st["armed"] else "motors off")
    if st.get("mode"):
        parts.append(f"mode {st['mode']}")
    if st.get("satellites") is not None:
        parts.append(f"GPS {st['satellites']} satellites")
    return f"{drone.name} — " + ", ".join(parts)


async def status(user_id: int | None, drone: Drone) -> dict[str, Any]:
    lock = _busy.setdefault(_key(user_id, drone), asyncio.Lock())
    if drone.kind == "mavlink":  # one owner of the link at a time
        async with lock:
            st = await asyncio.to_thread(_with_link, drone, lambda link: link.status())
    else:
        st = await asyncio.to_thread(_with_link, drone, lambda link: link.status())
    return {**st, "text": format_status(drone, st)}


def _amount(drone: Drone, action: str, amount: float | None) -> float:
    if action in MOVES:
        meters = float(amount if amount is not None else 1.0)
        if not 0 < meters <= drone.max_move_m:
            raise ValueError(f"{drone.name} moves at most {drone.max_move_m:g} m at a time.")
        return meters
    if action in TURNS:
        degrees = float(amount if amount is not None else 90)
        if not 0 < degrees <= 360:
            raise ValueError("Turns are 1-360 degrees.")
        return degrees if action == "turn_right" else -degrees
    return 0.0


async def fly(user_id: int, drone: Drone, action: str, amount: float | None, source: actuator_log.Source) -> str:
    """Take off, move, turn, climb or return home, within the drone's limits."""
    action = slug(action).replace("-", "_")
    if action in SAFE_ACTIONS:
        return await land_or_hover(user_id, drone, action, source)
    if action not in FLY_ACTIONS:
        raise ValueError(f"Unknown drone action '{action}'. Drone actions: {', '.join(FLY_ACTIONS + SAFE_ACTIONS)}.")
    value_ = _amount(drone, action, amount)
    lock = _busy.setdefault(_key(user_id, drone), asyncio.Lock())
    if lock.locked():
        raise ValueError(f"{drone.name} is still busy with the last command. Wait a moment, or land/hover it.")
    log_value = {"drone": drone.id, "action": action, "amount": value_}
    async with lock:
        try:
            text = await asyncio.to_thread(_with_link, drone, lambda link: _fly_sync(drone, link, action, value_))
        except (DroneError, ValueError) as exc:
            actuator_log.record(user_id, "drone", action, log_value, source, False, f"{drone.name}: {exc}")
            raise
    actuator_log.record(user_id, "drone", action, log_value, source, True, text)
    return text


def _fly_sync(drone: Drone, link: Any, action: str, amount: float) -> str:
    if action == "takeoff":
        st = link.status()
        if st.get("battery") is not None and st["battery"] < drone.min_battery:
            raise ValueError(f"{drone.name}'s battery is {st['battery']} % — below {drone.min_battery} %, so it won't take off.")
        height = min(2.0, drone.max_alt_m)
        link.takeoff(height)
        return f"{drone.name} took off."
    if action == "up":
        st = link.status()
        now = st.get("altitude_m")
        if now is None:
            raise ValueError(f"Can't read {drone.name}'s height, so it won't climb.")
        if now + amount > drone.max_alt_m:
            raise ValueError(f"{drone.name} is at {now:g} m; climbing {amount:g} m would pass its max height of {drone.max_alt_m:g} m.")
    if action in MOVES:
        link.move(action, amount)
        return f"{drone.name} moved {action} {amount:g} m."
    if action in TURNS:
        link.turn(amount)
        return f"{drone.name} turned {'right' if amount > 0 else 'left'} {abs(amount):g}°."
    link.return_home()
    return f"{drone.name} is returning home."


async def land_or_hover(user_id: int, drone: Drone, action: str, source: actuator_log.Source) -> str:
    """Never gated. On a Tello it goes out at once; on MAVLink it waits for the link (seconds)."""
    action = "hover" if action == "hover" else "land"
    lock = _busy.setdefault(_key(user_id, drone), asyncio.Lock())

    def _do(link: Any) -> None:
        (link.hover if action == "hover" else link.land)()

    try:
        if drone.kind == "mavlink":
            async with asyncio.timeout(20):
                async with lock:
                    await asyncio.to_thread(_with_link, drone, _do)
        else:
            await asyncio.to_thread(_with_link, drone, _do)
    except Exception as exc:  # noqa: BLE001
        text = f"{drone.name}: couldn't {action} — {exc}"
        actuator_log.record(user_id, "drone", action, {"drone": drone.id}, source, False, text)
        raise DroneError(text) from exc
    text = f"{drone.name} is {'hovering' if action == 'hover' else 'landing'}."
    actuator_log.record(user_id, "drone", action, {"drone": drone.id}, source, True, text)
    return text


async def land_all(user_id: int, source: actuator_log.Source) -> list[str]:
    out = []
    for d in list_drones(user_id):
        try:
            out.append(await land_or_hover(user_id, d, "land", source))
        except Exception as exc:  # noqa: BLE001
            out.append(str(exc))
    return out


async def emergency(user_id: int, drone: Drone) -> str:
    """Motors off at once: the drone falls. The user's own button only."""
    await asyncio.to_thread(_with_link, drone, lambda link: link.emergency())
    text = f"{drone.name}: EMERGENCY motor stop sent."
    actuator_log.record(user_id, "drone", "emergency", {"drone": drone.id}, "user", True, text)
    return text
