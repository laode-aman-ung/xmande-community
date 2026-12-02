from __future__ import annotations

from types import SimpleNamespace

import pytest
from conftest import login_headers
from fastapi.testclient import TestClient
from pymavlink import mavutil

from xone_agent import actuator_log, boats, drone_drivers, robots
from xone_agent.tools.boat_tools import BoatMoveTool, BoatStatusTool, BoatStopTool

MAV = mavutil.mavlink
HOME = (-6.1200000, 106.8300000)


def _msg(kind: str, **fields):
    return SimpleNamespace(get_type=lambda: kind, **fields)


class FakeBoatAutopilot:
    """Enough of a pymavlink link to an ArduPilot Rover (boat frame), or PX4."""

    def __init__(self, autopilot: int = 3, battery: int = 70) -> None:
        self.target_system, self.target_component = 1, 1
        self.commands: list[tuple] = []
        self.modes: list[str] = []
        self.local: list[tuple] = []
        self.globals: list[tuple] = []
        self.messages = {"HEARTBEAT": SimpleNamespace(autopilot=autopilot)}
        self.flightmode = "MANUAL"
        self.battery = battery
        self._mapping = (
            {"MANUAL": 0, "HOLD": 4, "LOITER": 5, "GUIDED": 15, "RTL": 11, "SMART_RTL": 12} if autopilot == 3 else {"MANUAL": 1, "HOLD": 2, "RTL": 3}
        )
        self._queue: list = []
        self.mav = SimpleNamespace(
            command_long_send=lambda s, c, command, conf, *p: self.commands.append((command, p)),
            set_position_target_local_ned_send=lambda *a: self.local.append(a[3:7]),
            set_position_target_global_int_send=lambda *a: self.globals.append((a[5] / 1e7, a[6] / 1e7)),
            request_data_stream_send=lambda *a: self._fill(),
        )

    def _fill(self):
        self._queue = [
            _msg("SYS_STATUS", battery_remaining=self.battery),
            _msg("GLOBAL_POSITION_INT", lat=int(HOME[0] * 1e7), lon=int(HOME[1] * 1e7), hdg=9000),
            _msg("VFR_HUD", groundspeed=1.24),
        ]

    def mode_mapping(self):
        return self._mapping

    def set_mode(self, number):
        self.modes.append({v: k for k, v in self._mapping.items()}[number])

    def recv_match(self, type=None, blocking=False, timeout=None):
        if type == "COMMAND_ACK":
            return SimpleNamespace(result=MAV.MAV_RESULT_ACCEPTED)
        return self._queue.pop(0) if self._queue else None

    def close(self):
        pass


@pytest.fixture()
def ap(monkeypatch, tmp_path):
    monkeypatch.setenv("XONE_DATA_DIR", str(tmp_path))
    monkeypatch.delenv("XONE_AGENT_TOKEN", raising=False)
    boats._busy.clear()
    fake = FakeBoatAutopilot()
    monkeypatch.setattr(drone_drivers, "open_mavlink", lambda conn, baud: fake)
    return fake


def test_store_limits(ap):
    b = boats.upsert(1, {"name": "Survey Boat", "address": "com3", "max_move_m": 999, "max_range_m": 99999})
    assert (b.address, b.max_move_m, b.max_range_m) == ("COM3", boats.HARD_MAX_MOVE_M, boats.HARD_MAX_RANGE_M)
    with pytest.raises(ValueError, match="MAVLink connection"):
        boats.upsert(1, {"name": "X", "address": "http://boat"})
    assert boats.find(2, "survey") is None
    assert 110 < boats.distance_m(HOME[0], HOME[1], HOME[0] + 0.001, HOME[1]) < 112


async def test_ardupilot_boat_moves_within_limits(ap):
    b = boats.upsert(1, {"name": "Survey Boat", "address": "udpin:0.0.0.0:14550", "max_move_m": 10, "max_range_m": 200})
    st = await boats.status(1, b)
    assert st["text"] == "Survey Boat — battery 70 %, at -6.120000, 106.830000, 1.2 m/s, heading 90°"
    assert await boats.command(1, b, "start", "user") == "Survey Boat is armed and holding, ready to move."
    assert ap.modes[-1] == "GUIDED" and ap.commands[-1][:2] == (MAV.MAV_CMD_COMPONENT_ARM_DISARM, (1, 0.0, 0.0, 0.0, 0.0, 0.0, 0.0))
    await boats.command(1, b, "left", "user", amount=8)
    assert ap.local[-1] == (MAV.MAV_FRAME_BODY_OFFSET_NED, 0b110111111000, 0, -8)
    with pytest.raises(ValueError, match="at most 10 m"):
        await boats.command(1, b, "forward", "user", amount=50)
    near = (HOME[0] + 0.001, HOME[1])  # ~111 m
    assert "111 m away" in await boats.command(1, b, "goto", "user", lat=near[0], lon=near[1])
    assert ap.globals[-1] == pytest.approx(near)
    with pytest.raises(ValueError, match="limit of 200 m"):
        await boats.command(1, b, "goto", "user", lat=HOME[0] + 0.01, lon=HOME[1])  # ~1.1 km
    await boats.command(1, b, "return_home", "user")
    assert ap.modes[-1] == "SMART_RTL"
    assert await boats.stop(1, b, "user") == "Survey Boat stopped (HOLD)."
    assert ap.modes[-1] == "HOLD"


async def test_low_battery_blocks_start(ap):
    ap.battery = 12
    b = boats.upsert(1, {"name": "Boat", "address": "COM3"})
    with pytest.raises(ValueError, match="below 30 %"):
        await boats.command(1, b, "start", "user")
    assert not ap.commands


async def test_px4_boat_can_only_hold_and_return(ap, monkeypatch):
    px4 = FakeBoatAutopilot(autopilot=12)
    monkeypatch.setattr(drone_drivers, "open_mavlink", lambda conn, baud: px4)
    b = boats.upsert(1, {"name": "PX", "address": "COM3"})
    await boats.command(1, b, "start", "user")
    with pytest.raises(boats.BoatError, match="need ArduPilot"):
        await boats.command(1, b, "forward", "user", amount=5)
    await boats.command(1, b, "return_home", "user")
    assert px4.modes[-1] == "RTL"


async def test_assistant_needs_approval_to_move_but_never_to_stop(ap):
    boats.upsert(3, {"name": "Boat", "address": "COM3"})
    assert BoatMoveTool.requires_approval is True
    assert getattr(BoatStopTool, "requires_approval", False) is False
    assert getattr(BoatStatusTool, "requires_approval", False) is False
    assert "battery 70 %" in await BoatStatusTool(user_id=3).invoke({"boat": "boat"})
    assert "armed" in await BoatMoveTool(user_id=3).invoke({"boat": "boat", "action": "start"})
    assert await BoatStopTool(user_id=3).invoke({}) == "Boat stopped (HOLD)."
    assert {e["source"] for e in actuator_log.read_log(3)} == {"assistant"}


def test_rc_boat_kit_is_a_car_kit_robot(ap):
    kit = robots.upsert(1, {"name": "RC Boat", "kind": "car", "body": "boat", "port": "COM9"})
    assert kit.body == "boat" and "forward" in kit.actions


def test_routes(ap):
    from xone_agent.server import app

    client = TestClient(app)
    assert client.get("/boats").status_code == 401
    assert client.post("/boats", json={"name": "Boat", "address": "COM3"}, headers=login_headers(1)).status_code == 200
    assert client.get("/boats", headers=login_headers(2)).json() == []
    assert "armed" in client.post("/boats/boat/command", json={"action": "start"}, headers=login_headers(1)).json()["result"]
    assert client.post("/boats/boat/command", json={"action": "sink"}, headers=login_headers(1)).status_code == 400
    assert client.post("/boats/boat/command", json={"action": "disarm"}, headers=login_headers(1)).json()["result"] == "Boat stopped and its motors are disarmed."
    assert client.post("/boats/stop-all", headers=login_headers(1)).json()["results"] == ["Boat stopped (HOLD)."]
