from __future__ import annotations

import asyncio
from types import SimpleNamespace

import pytest
from conftest import login_headers
from fastapi.testclient import TestClient
from pymavlink import mavutil

from xone_agent import actuator_log, drone_drivers, drones
from xone_agent.tools.drone_tools import DroneFlyTool, DroneLandTool, DroneStatusTool

MAV = mavutil.mavlink


class FakeTello:
    def __init__(self, battery: int = 80, height_dm: int = 0) -> None:
        self.battery, self.height_dm = battery, height_dm
        self.sent: list[str] = []

    def __call__(self, ip: str, command: str, timeout: float) -> str:
        self.sent.append(command)
        if command == "battery?":
            return str(self.battery)
        if command == "height?":
            return f"{self.height_dm}dm"
        if command == "takeoff":
            self.height_dm = 10
        return "ok"


class FakeFlightController:
    """Enough of a pymavlink connection for MavDrone."""

    def __init__(self, autopilot: int = 3, battery: int = 76, alt_mm: int = 3000) -> None:
        self.target_system, self.target_component = 1, 1
        self.commands: list[tuple] = []
        self.modes: list[str] = []
        self.positions: list[tuple] = []
        self.armed = False
        self.messages = {"HEARTBEAT": SimpleNamespace(autopilot=autopilot)}
        self.flightmode = "STABILIZE"
        self._battery, self._alt = battery, alt_mm
        self._mapping = {"GUIDED": 4, "LAND": 9, "RTL": 6, "BRAKE": 17, "LOITER": 5} if autopilot == 3 else {"LAND": 1, "RTL": 2, "LOITER": 3, "TAKEOFF": 4}
        self.mav = SimpleNamespace(
            command_long_send=self._cmd,
            set_position_target_local_ned_send=lambda *a: self.positions.append(a[3:8]),
            request_data_stream_send=lambda *a: [self.__dict__.pop(k, None) for k in ('_sent_status', '_sent_pos')],
        )

    def _cmd(self, sys, comp, command, conf, *params):
        self.commands.append((command, params))
        if command == MAV.MAV_CMD_COMPONENT_ARM_DISARM:
            self.armed = params[0] == 1

    def mode_mapping(self):
        return self._mapping

    def set_mode(self, number):
        self.modes.append({v: k for k, v in self._mapping.items()}[number])

    def motors_armed(self):
        return self.armed

    def recv_match(self, type=None, blocking=False, timeout=None):
        if type == "COMMAND_ACK":
            return SimpleNamespace(result=MAV.MAV_RESULT_ACCEPTED)
        if isinstance(type, list):
            if not hasattr(self, "_sent_status"):
                self._sent_status = True
                return _msg("SYS_STATUS", battery_remaining=self._battery)
            if not hasattr(self, "_sent_pos"):
                self._sent_pos = True
                return _msg("GLOBAL_POSITION_INT", relative_alt=self._alt)
            return None
        return _msg("HEARTBEAT", base_mode=MAV.MAV_MODE_FLAG_SAFETY_ARMED if self.armed else 0)

    def close(self):
        pass


def _msg(kind: str, **fields):
    return SimpleNamespace(get_type=lambda: kind, **fields)


@pytest.fixture()
def data(monkeypatch, tmp_path):
    monkeypatch.setenv("XONE_DATA_DIR", str(tmp_path))
    monkeypatch.delenv("XONE_AGENT_TOKEN", raising=False)
    drones._busy.clear()


@pytest.fixture()
def tello(data, monkeypatch):
    fake = FakeTello()
    monkeypatch.setattr(drone_drivers, "tello_send", fake)
    return fake


@pytest.fixture()
def fc(data, monkeypatch):
    fake = FakeFlightController()
    monkeypatch.setattr(drone_drivers, "open_mavlink", lambda conn, baud: fake)
    return fake


def test_store_limits(data):
    d = drones.upsert(1, {"name": "Tello", "kind": "tello", "max_alt_m": 500, "max_move_m": 50, "min_battery": 1})
    assert (d.address, d.max_alt_m, d.max_move_m, d.min_battery) == ("192.168.10.1", 120.0, 5.0, 15)
    assert drones.upsert(1, {"name": "Quad", "kind": "mavlink", "address": "udpin:0.0.0.0:14550"}).address == "udpin:0.0.0.0:14550"
    assert drones.upsert(1, {"name": "Quad", "kind": "mavlink", "address": "com4"}).address == "COM4"
    with pytest.raises(ValueError, match="MAVLink connection"):
        drones.upsert(1, {"name": "Q", "kind": "mavlink", "address": "udp:host:1; rm -rf"})
    with pytest.raises(ValueError, match="IP address"):
        drones.upsert(1, {"name": "T", "kind": "tello", "address": "tello.example.com"})
    assert drones.find(2, "tello") is None  # per user


async def test_tello_flies_within_limits(tello):
    d = drones.upsert(1, {"name": "Tello", "kind": "tello", "max_alt_m": 2, "max_move_m": 1.5})
    assert await drones.fly(1, d, "takeoff", None, "user") == "Tello took off."
    assert await drones.fly(1, d, "forward", 1.2, "user") == "Tello moved forward 1.2 m."
    assert await drones.fly(1, d, "turn_left", 45, "user") == "Tello turned left 45°."
    assert tello.sent[-1] == "ccw 45" and "forward 120" in tello.sent
    with pytest.raises(ValueError, match="at most 1.5 m"):
        await drones.fly(1, d, "forward", 3, "user")
    with pytest.raises(ValueError, match="max height of 2 m"):
        await drones.fly(1, d, "up", 1.5, "user")  # at 1 m already
    assert await drones.land_or_hover(1, d, "land", "user") == "Tello is landing."
    assert tello.sent[-1] == "land"


async def test_low_battery_blocks_takeoff(tello):
    tello.battery = 22
    d = drones.upsert(1, {"name": "Tello", "kind": "tello"})
    with pytest.raises(ValueError, match="below 30 %"):
        await drones.fly(1, d, "takeoff", None, "user")
    assert "takeoff" not in tello.sent
    assert actuator_log.read_log(1)[0]["ok"] is False


async def test_landing_is_not_blocked_by_a_running_command(data, monkeypatch):
    release = asyncio.Event()
    sent: list[str] = []
    loop = asyncio.get_running_loop()

    def slow(ip, command, timeout):
        sent.append(command)
        if command == "forward 100":
            asyncio.run_coroutine_threadsafe(release.wait(), loop).result(5)
        return "ok"

    monkeypatch.setattr(drone_drivers, "tello_send", slow)
    d = drones.upsert(1, {"name": "Tello", "kind": "tello"})
    moving = asyncio.create_task(drones.fly(1, d, "forward", 1, "user"))
    await asyncio.sleep(0.1)
    with pytest.raises(ValueError, match="still busy"):
        await drones.fly(1, d, "back", 1, "user")  # one flying command at a time
    assert await drones.land_or_hover(1, d, "hover", "user") == "Tello is hovering."  # but hover goes straight out
    assert "stop" in sent
    release.set()
    await moving


async def test_mavlink_arducopter(fc):
    d = drones.upsert(1, {"name": "Quad", "kind": "mavlink", "address": "udpin:0.0.0.0:14550", "max_alt_m": 4.5})
    st = await drones.status(1, d)
    assert st["battery"] == 76 and st["altitude_m"] == 3.0 and st["text"].startswith("Quad — battery 76 %")
    await drones.fly(1, d, "takeoff", None, "user")
    assert fc.modes[0] == "GUIDED" and fc.armed
    takeoff = [p for c, p in fc.commands if c == MAV.MAV_CMD_NAV_TAKEOFF][0]
    assert takeoff[6] == 2.0  # 2 m, never above max height
    await drones.fly(1, d, "left", 1, "user")
    assert fc.positions[-1] == (MAV.MAV_FRAME_BODY_OFFSET_NED, 0b110111111000, 0, -1, 0)
    with pytest.raises(ValueError, match="max height"):
        await drones.fly(1, d, "up", 2, "user")  # 3 m + 2 m > 4.5 m
    await drones.land_or_hover(1, d, "hover", "user")
    await drones.fly(1, d, "return_home", None, "user")
    assert fc.modes[-2:] == ["BRAKE", "RTL"]


async def test_mavlink_px4_has_no_step_moves(data, monkeypatch):
    fake = FakeFlightController(autopilot=12)
    monkeypatch.setattr(drone_drivers, "open_mavlink", lambda conn, baud: fake)
    d = drones.upsert(1, {"name": "PX", "kind": "mavlink", "address": "COM6"})
    await drones.fly(1, d, "takeoff", None, "user")
    assert "GUIDED" not in fake.modes
    with pytest.raises(drone_drivers.DroneError, match="need ArduPilot"):
        await drones.fly(1, d, "forward", 1, "user")
    await drones.land_or_hover(1, d, "hover", "user")
    assert fake.modes[-1] == "LOITER"


async def test_assistant_needs_approval_to_fly_but_never_to_land(tello):
    drones.upsert(3, {"name": "Tello", "kind": "tello"})
    assert DroneFlyTool.requires_approval is True
    assert getattr(DroneLandTool, "requires_approval", False) is False
    assert getattr(DroneStatusTool, "requires_approval", False) is False
    assert "battery 80 %" in await DroneStatusTool(user_id=3).invoke({"drone": "tello"})
    assert await DroneFlyTool(user_id=3).invoke({"drone": "tello", "action": "takeoff"}) == "Tello took off."
    assert await DroneLandTool(user_id=3).invoke({}) == "Tello is landing."
    assert not any(t.name == "drone_emergency" for t in (DroneFlyTool, DroneLandTool, DroneStatusTool))
    assert {e["source"] for e in actuator_log.read_log(3)} == {"assistant"}


def test_routes(tello):
    from xone_agent.server import app

    client = TestClient(app)
    assert client.get("/drones").status_code == 401
    assert client.post("/drones", json={"name": "Tello", "kind": "tello"}, headers=login_headers(1)).status_code == 200
    assert client.get("/drones", headers=login_headers(2)).json() == []
    assert client.post("/drones/tello/fly", json={"action": "takeoff"}, headers=login_headers(1)).json()["result"] == "Tello took off."
    assert client.post("/drones/tello/fly", json={"action": "flip"}, headers=login_headers(1)).status_code == 400
    assert client.post("/drones/land-all", headers=login_headers(1)).json()["results"] == ["Tello is landing."]
    assert client.post("/drones/tello/emergency", headers=login_headers(1)).json()["result"] == "Tello: EMERGENCY motor stop sent."
    assert tello.sent[-1] == "emergency"
