"""Robot boats (USVs), per XMANDE user: ArduPilot Rover with the boat frame (or PX4) over
MAVLink — a telemetry radio on a COM port, or UDP/TCP. RC boat kits (ESP32/Arduino) are
car-kit robots instead (robots.py, body="boat"), and ROS boats are ROS robots.

Safety, because a boat can hit swimmers or other boats, or drift off:

- the Assistant's moving commands (start, step moves, go to a point, keep position, return
  home) wait for the user's Allow click every time; ``stop`` (HOLD: motors stop) is never gated;
- start is refused below the boat's minimum battery (default 30 %);
- each step move is at most max_move_m (default 20 m, never above 200 m) and a "go to" point
  at most max_range_m from where the boat is now (default 100 m, never above 2 km);
- one command at a time per boat; stop waits for the link a few seconds at most.

Step moves and "go to" need ArduPilot's GUIDED mode; on PX4 the boat can stop, keep
position and return home.
"""

from __future__ import annotations

import asyncio
import json
import math
import re
import threading
import time
from dataclasses import asdict, dataclass
from pathlib import Path
from typing import Any

from . import actuator_log, drone_drivers
from .drone_drivers import DroneError as BoatError
from .named_commands import check_name, find_by_ref, slug
from .paths import data_dir, user_scope

HARD_MAX_MOVE_M = 200.0
HARD_MAX_RANGE_M = 2000.0
MOVES = ("forward", "back", "left", "right")
GATED = ("start", *MOVES, "goto", "keep_position", "return_home")
_CONN = re.compile(r"^(COM\d{1,3}|(udpin|udpout|udp|tcp|tcpin):[A-Za-z0-9.\-]+:\d{1,5})$", re.IGNORECASE)
_AUTOPILOT_PX4 = 12
_EARTH_R = 6_371_000.0

_lock = threading.Lock()


@dataclass
class Boat:
    id: str
    name: str
    address: str  # COM5, udpin:0.0.0.0:14550, tcp:host:5760
    baud_rate: int = 57600
    max_move_m: float = 20.0
    max_range_m: float = 100.0
    min_battery: int = 30


def _file(user_id: int | None) -> Path:
    return data_dir() / f"boats_{user_scope(user_id)}.json"


def _load(user_id: int | None) -> list[Boat]:
    path = _file(user_id)
    try:
        raw = json.loads(path.read_text(encoding="utf-8")) if path.is_file() else []
        return [Boat(**item) for item in raw]
    except (ValueError, TypeError):
        return []


def _save(user_id: int | None, boats: list[Boat]) -> None:
    path = _file(user_id)
    tmp = path.with_suffix(".tmp")
    tmp.write_text(json.dumps([asdict(b) for b in boats], ensure_ascii=False, indent=1), encoding="utf-8")
    tmp.replace(path)


def list_boats(user_id: int | None) -> list[Boat]:
    with _lock:
        return sorted(_load(user_id), key=lambda b: b.name.lower())


def find(user_id: int | None, ref: str) -> Boat | None:
    return find_by_ref(list_boats(user_id), ref)


def delete(user_id: int | None, boat_id: str) -> bool:
    with _lock:
        boats = _load(user_id)
        remaining = [b for b in boats if b.id != boat_id]
        if len(remaining) == len(boats):
            return False
        _save(user_id, remaining)
        return True


def upsert(user_id: int | None, data: dict[str, Any], boat_id: str | None = None) -> Boat:
    name = check_name(data.get("name", ""))
    address = str(data.get("address") or "").strip()
    if not _CONN.match(address):
        raise ValueError(f"'{address}' isn't a MAVLink connection (e.g. COM5, udpin:0.0.0.0:14550 or tcp:192.168.1.20:5760).")
    if address.upper().startswith("COM"):
        address = address.upper()
    baud = int(data.get("baud_rate") or 57600)
    if not 1200 <= baud <= 4_000_000:
        raise ValueError(f"Unsupported baud rate {baud}.")
    boat = Boat(
        slug(boat_id or data.get("id") or "") or slug(name) or "boat",
        name,
        address,
        baud,
        max(1.0, min(HARD_MAX_MOVE_M, float(data.get("max_move_m") or 20))),
        max(10.0, min(HARD_MAX_RANGE_M, float(data.get("max_range_m") or 100))),
        max(15, min(90, int(data.get("min_battery") or 30))),
    )
    with _lock:
        _save(user_id, [b for b in _load(user_id) if b.id != boat.id] + [boat])
    return boat


# --- MAVLink ---

def distance_m(lat1: float, lon1: float, lat2: float, lon2: float) -> float:
    p1, p2 = math.radians(lat1), math.radians(lat2)
    dp, dl = p2 - p1, math.radians(lon2 - lon1)
    a = math.sin(dp / 2) ** 2 + math.cos(p1) * math.cos(p2) * math.sin(dl / 2) ** 2
    return 2 * _EARTH_R * math.asin(math.sqrt(a))


class MavBoat:
    def __init__(self, boat: Boat) -> None:
        from pymavlink import mavutil

        self._mav = mavutil.mavlink
        self.link = drone_drivers.open_mavlink(boat.address, boat.baud_rate)
        hb = getattr(self.link, "messages", {}).get("HEARTBEAT")
        self.px4 = getattr(hb, "autopilot", None) == _AUTOPILOT_PX4

    def close(self) -> None:
        self.link.close()

    def _command(self, command: int, *params: float) -> None:
        p = list(params) + [0.0] * (7 - len(params))
        self.link.mav.command_long_send(self.link.target_system, self.link.target_component, command, 0, *p)
        reply = self.link.recv_match(type="COMMAND_ACK", blocking=True, timeout=4)
        if reply is None:
            raise BoatError("The boat's autopilot didn't acknowledge the command.")
        if reply.result != self._mav.MAV_RESULT_ACCEPTED:
            raise BoatError(f"The autopilot refused (result {reply.result}). Check its pre-arm messages (GPS, battery).")

    def _mode(self, *names: str) -> str:
        mapping = self.link.mode_mapping() or {}
        for name in names:
            if name in mapping:
                self.link.set_mode(mapping[name])
                return name
        raise BoatError(f"This autopilot has none of the modes {', '.join(names)}.")

    def status(self) -> dict[str, Any]:
        self.link.mav.request_data_stream_send(self.link.target_system, self.link.target_component, self._mav.MAV_DATA_STREAM_ALL, 4, 1)
        out: dict[str, Any] = {"battery": None, "lat": None, "lon": None, "heading": None, "speed_ms": None, "armed": None, "mode": None, "satellites": None}
        end = time.monotonic() + 2.5
        while time.monotonic() < end:
            msg = self.link.recv_match(type=["SYS_STATUS", "GLOBAL_POSITION_INT", "VFR_HUD", "GPS_RAW_INT", "HEARTBEAT"], blocking=True, timeout=0.5)
            if msg is None:
                continue
            kind = msg.get_type()
            if kind == "SYS_STATUS" and msg.battery_remaining >= 0:
                out["battery"] = int(msg.battery_remaining)
            elif kind == "GLOBAL_POSITION_INT" and (msg.lat or msg.lon):
                out["lat"], out["lon"] = msg.lat / 1e7, msg.lon / 1e7
                if msg.hdg != 65535:
                    out["heading"] = round(msg.hdg / 100)
            elif kind == "VFR_HUD":
                out["speed_ms"] = round(float(msg.groundspeed), 1)
            elif kind == "GPS_RAW_INT":
                out["satellites"] = int(msg.satellites_visible)
            elif kind == "HEARTBEAT":
                out["armed"] = bool(msg.base_mode & self._mav.MAV_MODE_FLAG_SAFETY_ARMED)
                out["mode"] = getattr(self.link, "flightmode", None)
        return out

    def start(self) -> None:
        """Arm, then hold still in GUIDED (ArduPilot) or HOLD (PX4), ready for moves."""
        self._mode("HOLD") if self.px4 else self._mode("GUIDED")
        self._command(self._mav.MAV_CMD_COMPONENT_ARM_DISARM, 1)

    def stop(self) -> None:
        self._mode("HOLD", "LOITER")

    def keep_position(self) -> None:
        self._mode("LOITER", "HOLD")

    def return_home(self) -> None:
        self._mode("SMART_RTL", "RTL")

    def disarm(self) -> None:
        self._command(self._mav.MAV_CMD_COMPONENT_ARM_DISARM, 0)

    def _guided(self) -> None:
        if self.px4:
            raise BoatError("Step moves and 'go to' need ArduPilot (GUIDED mode). On PX4 use stop, keep position and return home.")
        self._mode("GUIDED")

    def move(self, direction: str, meters: float) -> None:
        self._guided()
        x, y = {"forward": (meters, 0), "back": (-meters, 0), "right": (0, meters), "left": (0, -meters)}[direction]
        self.link.mav.set_position_target_local_ned_send(
            0, self.link.target_system, self.link.target_component, self._mav.MAV_FRAME_BODY_OFFSET_NED, 0b110111111000, x, y, 0, 0, 0, 0, 0, 0, 0, 0, 0
        )

    def goto(self, lat: float, lon: float) -> None:
        self._guided()
        self.link.mav.set_position_target_global_int_send(
            0, self.link.target_system, self.link.target_component, self._mav.MAV_FRAME_GLOBAL_RELATIVE_ALT_INT, 0b110111111000,
            int(lat * 1e7), int(lon * 1e7), 0, 0, 0, 0, 0, 0, 0, 0, 0,
        )


# --- Commands ---

_busy: dict[str, asyncio.Lock] = {}


def _lock_for(user_id: int | None, boat: Boat) -> asyncio.Lock:
    return _busy.setdefault(f"{user_scope(user_id)}:{boat.id}", asyncio.Lock())


def _with_link(boat: Boat, fn: Any) -> Any:
    link = MavBoat(boat)
    try:
        return fn(link)
    finally:
        link.close()


def format_status(boat: Boat, st: dict[str, Any]) -> str:
    parts = [f"battery {st['battery']} %" if st.get("battery") is not None else "battery unknown"]
    if st.get("lat") is not None:
        parts.append(f"at {st['lat']:.6f}, {st['lon']:.6f}")
    if st.get("speed_ms") is not None:
        parts.append(f"{st['speed_ms']} m/s")
    if st.get("heading") is not None:
        parts.append(f"heading {st['heading']}°")
    if st.get("armed") is not None:
        parts.append("motors armed" if st["armed"] else "motors off")
    if st.get("mode"):
        parts.append(f"mode {st['mode']}")
    return f"{boat.name} — " + ", ".join(parts)


async def status(user_id: int | None, boat: Boat) -> dict[str, Any]:
    async with _lock_for(user_id, boat):
        st = await asyncio.to_thread(_with_link, boat, lambda link: link.status())
    return {**st, "text": format_status(boat, st)}


def _run_sync(boat: Boat, link: MavBoat, action: str, amount: float | None, lat: float | None, lon: float | None) -> str:
    if action == "start":
        st = link.status()
        if st.get("battery") is not None and st["battery"] < boat.min_battery:
            raise ValueError(f"{boat.name}'s battery is {st['battery']} % — below {boat.min_battery} %, so it won't start.")
        link.start()
        return f"{boat.name} is armed and holding, ready to move."
    if action in MOVES:
        meters = float(amount if amount is not None else 5)
        if not 0 < meters <= boat.max_move_m:
            raise ValueError(f"{boat.name} moves at most {boat.max_move_m:g} m at a time.")
        link.move(action, meters)
        return f"{boat.name} is heading {action} {meters:g} m."
    if action == "goto":
        if lat is None or lon is None or not (-90 <= lat <= 90 and -180 <= lon <= 180):
            raise ValueError("'go to' needs a latitude and longitude.")
        st = link.status()
        if st.get("lat") is None:
            raise ValueError(f"{boat.name} has no GPS position, so it won't go to a point.")
        dist = distance_m(st["lat"], st["lon"], lat, lon)
        if dist > boat.max_range_m:
            raise ValueError(f"That point is {dist:.0f} m away — more than {boat.name}'s limit of {boat.max_range_m:g} m.")
        link.goto(lat, lon)
        return f"{boat.name} is heading to {lat:.6f}, {lon:.6f} ({dist:.0f} m away)."
    if action == "keep_position":
        link.keep_position()
        return f"{boat.name} is keeping its position."
    link.return_home()
    return f"{boat.name} is returning home."


async def command(
    user_id: int, boat: Boat, action: str, source: actuator_log.Source, amount: float | None = None, lat: float | None = None, lon: float | None = None
) -> str:
    action = slug(action).replace("-", "_")
    if action in ("stop", "disarm"):
        return await stop(user_id, boat, source, disarm=action == "disarm")
    if action not in GATED:
        raise ValueError(f"Unknown boat command '{action}'. Boat commands: {', '.join(GATED)}, stop, disarm.")
    lock = _lock_for(user_id, boat)
    if lock.locked():
        raise ValueError(f"{boat.name} is still busy with the last command. Wait a moment, or stop it.")
    value = {"boat": boat.id, "action": action, "amount": amount, "lat": lat, "lon": lon}
    async with lock:
        try:
            text = await asyncio.to_thread(_with_link, boat, lambda link: _run_sync(boat, link, action, amount, lat, lon))
        except (BoatError, ValueError) as exc:
            actuator_log.record(user_id, "boat", action, value, source, False, f"{boat.name}: {exc}")
            raise
    actuator_log.record(user_id, "boat", action, value, source, True, text)
    return text


async def stop(user_id: int, boat: Boat, source: actuator_log.Source, disarm: bool = False) -> str:
    """Never gated: HOLD (motors stop), and optionally disarm. Waits for the link at most 20 s."""

    def _do(link: MavBoat) -> None:
        link.stop()
        if disarm:
            link.disarm()

    try:
        async with asyncio.timeout(20):
            async with _lock_for(user_id, boat):
                await asyncio.to_thread(_with_link, boat, _do)
    except Exception as exc:  # noqa: BLE001
        text = f"{boat.name}: couldn't stop — {exc}"
        actuator_log.record(user_id, "boat", "stop", {"boat": boat.id}, source, False, text)
        raise BoatError(text) from exc
    text = f"{boat.name} stopped" + (" and its motors are disarmed." if disarm else " (HOLD).")
    actuator_log.record(user_id, "boat", "disarm" if disarm else "stop", {"boat": boat.id}, source, True, text)
    return text


async def stop_all(user_id: int, source: actuator_log.Source) -> list[str]:
    out = []
    for b in list_boats(user_id):
        try:
            out.append(await stop(user_id, b, source))
        except Exception as exc:  # noqa: BLE001
            out.append(str(exc))
    return out
