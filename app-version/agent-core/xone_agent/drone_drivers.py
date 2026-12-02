"""Talking to drones. Everything here blocks; drones.py runs it in a thread.

- ``Tello``: DJI/Ryze Tello and Tello EDU over the Tello's own Wi-Fi, with its text SDK
  (UDP 8889: ``takeoff``, ``land``, ``stop`` = hover, ``forward 100`` in cm, ``cw 90``…).
- ``MavDrone``: ArduPilot or PX4 over MAVLink (pymavlink): a telemetry radio on a COM port,
  or UDP/TCP (e.g. ``udpin:0.0.0.0:14550`` from a companion computer or a simulator).
  Step moves and turns need ArduPilot's GUIDED mode; PX4 gets take off, hover, land and
  return home.

Both transports are swappable so tests can fly fake drones.
"""

from __future__ import annotations

import math
import re
import socket
import time
from typing import Any, Callable


class DroneError(RuntimeError):
    """The drone didn't answer, or refused."""


# --- Tello ---

TELLO_PORT = 8889


def _tello_udp(ip: str, command: str, timeout: float) -> str:
    sock = socket.socket(socket.AF_INET, socket.SOCK_DGRAM)
    sock.bind(("", 0))
    try:
        sock.settimeout(3.0)
        sock.sendto(b"command", (ip, TELLO_PORT))  # enter SDK mode (harmless when already in it)
        try:
            sock.recvfrom(1024)
        except socket.timeout as exc:
            raise DroneError(f"No answer from the Tello at {ip}. Is it switched on, and is this PC on its Wi-Fi (TELLO-…)?") from exc
        sock.settimeout(timeout)
        sock.sendto(command.encode("ascii"), (ip, TELLO_PORT))
        data, _ = sock.recvfrom(1024)
        return data.decode("utf-8", "ignore").strip()
    except socket.timeout as exc:
        raise DroneError(f"The Tello didn't confirm '{command}' in time.") from exc
    finally:
        sock.close()


# Tests swap this for a fake Tello.
tello_send: Callable[[str, str, float], str] = _tello_udp


class Tello:
    def __init__(self, ip: str) -> None:
        self.ip = ip

    def _ok(self, command: str, timeout: float = 15.0) -> None:
        reply = tello_send(self.ip, command, timeout)
        if reply.lower() != "ok":
            raise DroneError(f"The Tello refused '{command}': {reply or 'no reason given'}.")

    def status(self) -> dict[str, Any]:
        battery = tello_send(self.ip, "battery?", 3.0)
        height = tello_send(self.ip, "height?", 3.0)
        m = re.match(r"(-?\d+)\s*dm", height)
        return {
            "battery": int(battery) if battery.strip().isdigit() else None,
            "altitude_m": int(m.group(1)) / 10 if m else None,
        }

    def takeoff(self, altitude_m: float) -> None:
        self._ok("takeoff", 20.0)

    def land(self) -> None:
        self._ok("land", 20.0)

    def hover(self) -> None:
        self._ok("stop", 5.0)

    def move(self, direction: str, meters: float) -> None:
        cm = max(20, min(500, round(meters * 100)))
        self._ok(f"{direction} {cm}", 20.0)

    def turn(self, degrees: float) -> None:
        self._ok(f"{'cw' if degrees > 0 else 'ccw'} {max(1, min(360, round(abs(degrees))))}", 10.0)

    def return_home(self) -> None:
        raise DroneError("A Tello has no return-home: use land.")

    def emergency(self) -> None:
        tello_send(self.ip, "emergency", 3.0)

    def close(self) -> None:
        pass


# --- MAVLink (ArduPilot / PX4) ---

def _mav_connect(connection: str, baud: int) -> Any:
    from pymavlink import mavutil

    try:
        link = mavutil.mavlink_connection(connection, baud=baud, source_system=255, autoreconnect=False)
    except Exception as exc:  # noqa: BLE001 - serial/socket errors of all kinds
        raise DroneError(f"Can't open {connection}: {exc}") from exc
    if not link.wait_heartbeat(timeout=8):
        link.close()
        raise DroneError(f"No heartbeat from a flight controller on {connection}. Is the drone powered and the telemetry link connected?")
    return link


# Tests swap this for a fake flight controller.
open_mavlink: Callable[[str, int], Any] = _mav_connect

_AUTOPILOT_PX4 = 12


class MavDrone:
    def __init__(self, connection: str, baud: int) -> None:
        from pymavlink import mavutil

        self._mav = mavutil.mavlink
        self.link = open_mavlink(connection, baud)
        self.px4 = getattr(self.link, "autopilot", None) == _AUTOPILOT_PX4 or getattr(getattr(self.link, "messages", {}).get("HEARTBEAT"), "autopilot", None) == _AUTOPILOT_PX4

    def close(self) -> None:
        self.link.close()

    def _command(self, command: int, *params: float, ack: bool = True) -> None:
        p = list(params) + [0.0] * (7 - len(params))
        self.link.mav.command_long_send(self.link.target_system, self.link.target_component, command, 0, *p)
        if not ack:
            return
        reply = self.link.recv_match(type="COMMAND_ACK", blocking=True, timeout=4)
        if reply is None:
            raise DroneError("The flight controller didn't acknowledge the command.")
        if reply.result != self._mav.MAV_RESULT_ACCEPTED:
            raise DroneError(f"The flight controller refused (result {reply.result}). Check it's ready to fly (GPS, pre-arm checks).")

    def _mode(self, *names: str) -> str:
        mapping = self.link.mode_mapping() or {}
        for name in names:
            if name in mapping:
                self.link.set_mode(mapping[name])
                return name
        raise DroneError(f"This flight controller has none of the modes {', '.join(names)}.")

    def status(self) -> dict[str, Any]:
        self.link.mav.request_data_stream_send(self.link.target_system, self.link.target_component, self._mav.MAV_DATA_STREAM_ALL, 4, 1)
        out: dict[str, Any] = {"battery": None, "altitude_m": None, "armed": None, "mode": None, "gps_fix": None, "satellites": None}
        end = time.monotonic() + 2.5
        while time.monotonic() < end:
            msg = self.link.recv_match(type=["SYS_STATUS", "GLOBAL_POSITION_INT", "GPS_RAW_INT", "HEARTBEAT"], blocking=True, timeout=0.5)
            if msg is None:
                continue
            kind = msg.get_type()
            if kind == "SYS_STATUS" and msg.battery_remaining >= 0:
                out["battery"] = int(msg.battery_remaining)
            elif kind == "GLOBAL_POSITION_INT":
                out["altitude_m"] = round(msg.relative_alt / 1000, 1)
            elif kind == "GPS_RAW_INT":
                out["gps_fix"], out["satellites"] = int(msg.fix_type), int(msg.satellites_visible)
            elif kind == "HEARTBEAT":
                out["armed"] = bool(msg.base_mode & self._mav.MAV_MODE_FLAG_SAFETY_ARMED)
                out["mode"] = getattr(self.link, "flightmode", None)
        return out

    def takeoff(self, altitude_m: float) -> None:
        if not self.px4:
            self._mode("GUIDED")
        self._command(self._mav.MAV_CMD_COMPONENT_ARM_DISARM, 1)
        end = time.monotonic() + 6
        while not self.link.motors_armed() and time.monotonic() < end:
            self.link.recv_match(type="HEARTBEAT", blocking=True, timeout=1)
        if not self.link.motors_armed():
            raise DroneError("The drone didn't arm. Check its pre-arm messages (GPS, calibration, battery).")
        # PX4 takes off to its own MIS_TAKEOFF_ALT (NaN = default); ArduPilot to this height above home.
        self._command(self._mav.MAV_CMD_NAV_TAKEOFF, 0, 0, 0, math.nan, math.nan, math.nan, math.nan if self.px4 else altitude_m)

    def land(self) -> None:
        self._mode("LAND")

    def hover(self) -> None:
        self._mode("BRAKE", "LOITER", "HOLD", "POSHOLD")

    def return_home(self) -> None:
        self._mode("RTL")

    def _guided(self) -> None:
        if self.px4:
            raise DroneError("Step-by-step moves need ArduPilot (GUIDED mode). On PX4 use take off, hover, land and return home.")
        self._mode("GUIDED")

    def move(self, direction: str, meters: float) -> None:
        self._guided()
        x, y, z = {"forward": (meters, 0, 0), "back": (-meters, 0, 0), "right": (0, meters, 0), "left": (0, -meters, 0), "up": (0, 0, -meters), "down": (0, 0, meters)}[direction]
        position_only = 0b110111111000
        self.link.mav.set_position_target_local_ned_send(
            0, self.link.target_system, self.link.target_component, self._mav.MAV_FRAME_BODY_OFFSET_NED, position_only, x, y, z, 0, 0, 0, 0, 0, 0, 0, 0
        )

    def turn(self, degrees: float) -> None:
        self._guided()
        self._command(self._mav.MAV_CMD_CONDITION_YAW, abs(degrees), 30, 1 if degrees > 0 else -1, 1)

    def emergency(self) -> None:
        self._command(self._mav.MAV_CMD_COMPONENT_ARM_DISARM, 0, 21196, ack=False)  # force disarm: motors stop
