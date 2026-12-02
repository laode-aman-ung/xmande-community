from __future__ import annotations

import json

import pytest
from conftest import login_headers
from fastapi.testclient import TestClient

from xone_agent import actuator_log, mqtt_devices, smarthome
from xone_agent.tools.smarthome_tools import MqttDeviceCommandAskTool, MqttDeviceCommandTool, MqttListDevicesTool


@pytest.fixture()
def published(monkeypatch, tmp_path):
    """Fresh data dir; MQTT publishes are recorded instead of sent."""
    monkeypatch.setenv("XONE_DATA_DIR", str(tmp_path))
    monkeypatch.delenv("XONE_AGENT_TOKEN", raising=False)
    sent: list[tuple] = []

    async def fake_publish(user_id, topic, payload, retain=False):
        sent.append((user_id, topic, payload, retain))
        return {"published": True}

    monkeypatch.setattr(smarthome, "mqtt_publish", fake_publish)
    return sent


def test_store_validates_and_is_per_user(published):
    with pytest.raises(ValueError, match="wildcards"):
        mqtt_devices.upsert(1, "Lampu", "cmnd/+/POWER", {"on": "ON"})
    with pytest.raises(ValueError, match="at least one command"):
        mqtt_devices.upsert(1, "Lampu", "cmnd/lampu/POWER", {})
    with pytest.raises(ValueError, match="Risk"):
        mqtt_devices.upsert(1, "Lampu", "cmnd/lampu/POWER", {"on": "ON"}, risk="yolo")

    lamp = mqtt_devices.upsert(1, "Lampu Meja", "cmnd/lampu/POWER", {"On": "ON", "off": "OFF"}, risk="low")
    assert lamp.id == "lampu-meja" and lamp.commands == {"on": "ON", "off": "OFF"}
    assert mqtt_devices.find(1, "meja").id == "lampu-meja"
    assert mqtt_devices.find(2, "meja") is None  # another XONE user's devices are separate


async def test_low_risk_devices_go_directly_and_ask_devices_need_approval(published):
    mqtt_devices.upsert(4, "Lampu Meja", "cmnd/lampu/POWER", {"on": "ON", "off": "OFF"}, risk="low")
    mqtt_devices.upsert(4, "Pompa Air", "cmnd/pompa/POWER", {"on": "ON", "off": "OFF"}, risk="ask")

    listed = json.loads(await MqttListDevicesTool(user_id=4).invoke({}))
    assert {d["device"]: d["risk"] for d in listed["devices"]} == {"Lampu Meja": "low", "Pompa Air": "ask"}

    assert await MqttDeviceCommandTool(user_id=4).invoke({"device": "lampu meja", "command": "on"}) == "Sent 'on' to Lampu Meja."
    refused = await MqttDeviceCommandTool(user_id=4).invoke({"device": "pompa", "command": "on"})
    assert "mqtt_device_command_ask" in refused
    assert "has no 'blink'" in await MqttDeviceCommandTool(user_id=4).invoke({"device": "lampu meja", "command": "blink"})
    assert published == [(4, "cmnd/lampu/POWER", "ON", False)]  # the pump was never switched

    assert MqttDeviceCommandAskTool.requires_approval is True
    assert getattr(MqttDeviceCommandTool, "requires_approval", False) is False
    assert await MqttDeviceCommandAskTool(user_id=4).invoke({"device": "pompa", "command": "off"}) == "Sent 'off' to Pompa Air."
    assert published[-1] == (4, "cmnd/pompa/POWER", "OFF", False)

    log = actuator_log.read_log(4)
    assert [(e["actuator"], e["action"], e["source"], e["ok"]) for e in log] == [
        ("mqtt", "off", "assistant", True),
        ("mqtt", "on", "assistant", True),
    ]


def test_routes_are_per_user_and_log_the_users_clicks(published):
    from xone_agent.server import app

    client = TestClient(app)
    assert client.get("/smarthome/mqtt/devices").status_code == 401
    created = client.post(
        "/smarthome/mqtt/devices",
        json={"name": "Pompa Air", "topic": "cmnd/pompa/POWER", "commands": {"on": "ON"}, "risk": "ask"},
        headers=login_headers(1),
    )
    assert created.status_code == 200 and created.json()["id"] == "pompa-air"
    assert client.get("/smarthome/mqtt/devices", headers=login_headers(2)).json() == []
    assert client.post("/smarthome/mqtt/devices", json={"name": "x", "topic": "a/#", "commands": {"on": "1"}}, headers=login_headers(1)).status_code == 400

    # The user's own button works directly, even for an "ask" device.
    res = client.post("/smarthome/mqtt/devices/pompa-air/send", json={"command": "on"}, headers=login_headers(1))
    assert res.json() == {"result": "Sent 'on' to Pompa Air."}
    assert client.post("/smarthome/mqtt/devices/pompa-air/send", json={"command": "on"}, headers=login_headers(2)).status_code == 404
    entry = actuator_log.read_log(1)[0]
    assert entry["source"] == "user" and entry["actuator"] == "mqtt"

    assert client.delete("/smarthome/mqtt/devices/pompa-air", headers=login_headers(1)).status_code == 200
    assert client.get("/smarthome/mqtt/devices", headers=login_headers(1)).json() == []
