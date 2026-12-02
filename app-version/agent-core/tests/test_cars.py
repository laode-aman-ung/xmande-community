from __future__ import annotations

import asyncio
import json

import httpx
import pytest
from conftest import login_headers
from fastapi.testclient import TestClient

from xone_agent import actuator_log, cars, robot_car, robot_servo, robots, smarthome
from xone_agent.tools.car_tools import CarActionAskTool, CarActionTool, CarStatusTool
from xone_agent.tools.robot_tools import RobotActionTool, RobotStopTool


class FakePort:
    def __init__(self) -> None:
        self.written: list[str] = []

    def write(self, data: bytes) -> int:
        self.written.append(data.decode())
        return len(data)

    def read(self, size: int = 1) -> bytes:
        return b""

    def reset_input_buffer(self) -> None:
        pass

    def close(self) -> None:
        pass


@pytest.fixture()
def data(monkeypatch, tmp_path):
    monkeypatch.setenv("XONE_DATA_DIR", str(tmp_path))
    monkeypatch.delenv("XONE_AGENT_TOKEN", raising=False)
    robots._running.clear()
    robots._last.clear()


@pytest.fixture()
def port(data, monkeypatch):
    fake = FakePort()
    monkeypatch.setattr(robot_servo, "open_serial", lambda p, b, t: fake)
    return fake


@pytest.fixture()
def web(data, monkeypatch):
    hits: list[str] = []

    def handler(request: httpx.Request) -> httpx.Response:
        hits.append(request.url.params.get("State", ""))
        return httpx.Response(200, text="ok")

    monkeypatch.setattr(robot_car, "http_transport", httpx.MockTransport(handler))
    return hits


# --- Robot car kits ---

def test_car_kit_defaults_and_validation(data):
    car = robots.upsert(1, {"name": "Rover", "kind": "car", "link": "serial", "port": "COM7", "commands": {"horn": "H"}})
    assert car.commands == {"forward": "F", "backward": "B", "left": "L", "right": "R", "stop": "S", "horn": "H"}
    assert car.actions["forward"] == {"type": "drive", "command": "forward", "duration_s": 1.0}
    assert car.actions["horn"] == {"type": "send", "command": "horn"} and "stop" not in car.actions
    assert robots.upsert(1, {"name": "Fast", "kind": "car", "port": "COM7", "drive_s": 60}).drive_s == robot_car.MAX_DRIVE_S
    with pytest.raises(ValueError, match="local network"):
        robots.upsert(1, {"name": "W", "kind": "car", "link": "http", "url": "http://example.com/?State={cmd}"})
    with pytest.raises(ValueError, match="placeholder"):
        robots.upsert(1, {"name": "W", "kind": "car", "link": "http", "url": "http://192.168.4.1/"})
    assert robot_car.check_url("http://esp32car.local/go?State={cmd}")


async def test_serial_drive_always_ends_with_stop(port):
    car = robots.upsert(1, {"name": "Rover", "kind": "car", "port": "COM7", "drive_s": 0.2})
    await robots.start_action(1, car, "forward", "user")
    await robots.wait_idle(1, car)
    assert port.written == ["F", "S"]
    # Stopped mid-drive: still ends with S, and the log says so.
    long = robots.upsert(1, {"name": "Rover", "kind": "car", "port": "COM7", "drive_s": 5})
    await robots.start_action(1, long, "left", "assistant")
    await asyncio.sleep(0.1)
    assert "was doing 'left'" in await robots.stop(1, long, "user")
    assert port.written[-2:] == ["L", "S"]
    assert robots.status(1, long)["last"]["result"] == "Rover: 'left' stopped"


async def test_wifi_car_drives_and_stops(web):
    car = robots.upsert(1, {"name": "ESP Car", "kind": "car", "link": "http", "url": "http://192.168.4.1/?State={cmd}", "drive_s": 0.2})
    await robots.start_action(1, car, "backward", "user")
    await robots.wait_idle(1, car)
    assert web == ["B", "S"]
    await robots.start_action(1, robots.upsert(1, {**robots.asdict(car), "drive_s": 5}), "forward", "user")
    await asyncio.sleep(0.1)
    await robots.stop(1, robots.find(1, "esp car"), "user")
    assert web[-1] == "S" and web.count("S") >= 2


async def test_assistant_drives_only_with_approval(port):
    robots.upsert(2, {"name": "Rover", "kind": "car", "port": "COM7", "drive_s": 0.2})
    assert RobotActionTool.requires_approval is True  # the same gate as humanoids
    assert "started 'forward'" in await RobotActionTool(user_id=2).invoke({"robot": "rover", "action": "forward"})
    await robots.wait_idle(2, robots.find(2, "rover"))
    assert "Stopped Rover" in await RobotStopTool(user_id=2).invoke({"robot": "rover"})
    assert port.written == ["F", "S", "S"]


# --- Connected cars through Home Assistant ---

STATES = [
    {"entity_id": "device_tracker.model_y_location", "domain": "device_tracker", "state": "home", "friendly_name": "Model Y Location", "attributes": {"latitude": -6.2, "longitude": 106.8}},
    {"entity_id": "lock.model_y_charge_port_lock", "domain": "lock", "state": "locked", "friendly_name": "Model Y Charge port", "attributes": {}},
    {"entity_id": "lock.model_y_lock", "domain": "lock", "state": "locked", "friendly_name": "Model Y Doors", "attributes": {}},
    {"entity_id": "sensor.model_y_battery_level", "domain": "sensor", "state": "78", "friendly_name": "Model Y Battery", "attributes": {"unit_of_measurement": "%"}},
    {"entity_id": "climate.model_y_climate", "domain": "climate", "state": "off", "friendly_name": "Model Y Climate", "attributes": {}},
    {"entity_id": "button.model_y_honk_horn", "domain": "button", "state": "unknown", "friendly_name": "Model Y Honk", "attributes": {}},
    {"entity_id": "device_tracker.my_phone", "domain": "device_tracker", "state": "home", "friendly_name": "Phone", "attributes": {}},
    {"entity_id": "light.kitchen", "domain": "light", "state": "on", "friendly_name": "Kitchen", "attributes": {}},
]


@pytest.fixture()
def ha(data, monkeypatch):
    calls: list[tuple] = []

    async def fake_states(user_id, domain=None, transport=None):
        return STATES

    async def fake_call(user_id, domain, service, entity_id=None, data=None, transport=None):
        calls.append((domain, service, entity_id))
        return []

    monkeypatch.setattr(smarthome, "ha_list_states", fake_states)
    monkeypatch.setattr(smarthome, "ha_call_service", fake_call)
    return calls


async def test_finds_the_car_in_home_assistant(ha):
    found = await cars.candidates(1)
    assert [c["prefix"] for c in found] == ["model_y"]  # the phone tracker isn't a car
    assert "light.kitchen" not in [e["entity_id"] for e in found[0]["entities"]]


async def test_connected_car_status_and_risk(ha):
    car = cars.upsert(1, "Model Y", [s["entity_id"] for s in STATES[:6]])
    assert set(cars.available_actions(car)) == {"lock", "unlock", "climate_on", "climate_off", "honk"}
    text = await CarStatusTool(user_id=1).invoke({"car": "model y"})
    assert "Model Y Battery: 78 %" in text and "(-6.2, 106.8)" in text
    assert "car_action_ask" in await CarActionTool(user_id=1).invoke({"car": "model y", "action": "unlock"})
    assert ha == []  # not unlocked
    assert CarActionAskTool.requires_approval is True and getattr(CarActionTool, "requires_approval", False) is False
    await CarActionTool(user_id=1).invoke({"car": "model y", "action": "lock"})
    await CarActionAskTool(user_id=1).invoke({"car": "model y", "action": "unlock"})
    assert ha == [("lock", "lock", "lock.model_y_lock"), ("lock", "unlock", "lock.model_y_lock")]  # the doors, not the charge port
    assert "can't 'start_charging'" in await CarActionTool(user_id=1).invoke({"car": "model y", "action": "start_charging"})
    assert [e["source"] for e in actuator_log.read_log(1)] == ["assistant", "assistant"]
    with pytest.raises(ValueError, match="Not a car entity"):
        cars.upsert(1, "X", ["light.kitchen"])


def test_car_routes_need_login_and_are_per_user(ha):
    from xone_agent.server import app

    client = TestClient(app)
    assert client.get("/cars").status_code == 401
    assert client.get("/cars/candidates", headers=login_headers(1)).json()["cars"][0]["name"] == "Model Y"
    saved = client.post("/cars", json={"name": "Model Y", "entities": ["lock.model_y_lock", "sensor.model_y_battery_level"]}, headers=login_headers(1)).json()
    assert saved["actions"] == {"lock": "low", "unlock": "ask"}
    assert client.get("/cars", headers=login_headers(2)).json() == []
    assert "78 %" in client.get("/cars/model-y/status", headers=login_headers(1)).json()["text"]
    assert client.post("/cars/model-y/action", json={"action": "unlock"}, headers=login_headers(1)).json()["result"] == "Model Y: unlock sent."
    assert json.loads(json.dumps(actuator_log.read_log(1)[0]))["source"] == "user"
