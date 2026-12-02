from __future__ import annotations

import json

import pytest
from conftest import login_headers
from fastapi.testclient import TestClient

from xone_agent import actuator_log, ble_devices
from xone_agent.tools.ble_tools import BleDeviceCommandAskTool, BleDeviceCommandTool, BleListDevicesTool, BleScanTool


@pytest.fixture()
def writes(monkeypatch, tmp_path):
    """Fresh data dir; Bluetooth writes and scans are faked."""
    monkeypatch.setenv("XONE_DATA_DIR", str(tmp_path))
    monkeypatch.delenv("XONE_AGENT_TOKEN", raising=False)
    sent: list[tuple] = []

    async def fake_write(address, characteristic, data, with_response):
        sent.append((address, characteristic, data))

    async def fake_scan(seconds=6.0):
        return [{"address": "AA:BB:CC:DD:EE:01", "name": "BLE Bulb", "rssi": -48}]

    monkeypatch.setattr(ble_devices, "_write", fake_write)
    monkeypatch.setattr(ble_devices, "scan", fake_scan)
    return sent


def test_store_validates_and_is_per_user(writes):
    with pytest.raises(ValueError, match="Bluetooth address"):
        ble_devices.upsert(1, "Bulb", "not-an-address", "ffe1", {"on": "ON"})
    with pytest.raises(ValueError, match="characteristic"):
        ble_devices.upsert(1, "Bulb", "AA:BB:CC:DD:EE:01", "zz", {"on": "ON"})
    with pytest.raises(ValueError, match="hex"):
        ble_devices.upsert(1, "Bulb", "AA:BB:CC:DD:EE:01", "ffe1", {"on": "hex:ZZ"})
    bulb = ble_devices.upsert(1, "BLE Bulb", "aa:bb:cc:dd:ee:01", "FFE1", {"on": "hex:cc 23 33", "off": "OFF"}, risk="low")
    assert bulb.address == "AA:BB:CC:DD:EE:01" and bulb.characteristic == "ffe1"
    assert ble_devices.encode_payload("hex:cc 23 33") == b"\xcc\x23\x33"
    assert ble_devices.find(2, "bulb") is None  # another XONE user's devices are separate


async def test_low_risk_devices_go_directly_and_ask_devices_need_approval(writes):
    ble_devices.upsert(4, "BLE Bulb", "AA:BB:CC:DD:EE:01", "ffe1", {"on": "hex:cc2333"}, risk="low")
    ble_devices.upsert(4, "Smart Lock", "AA:BB:CC:DD:EE:02", "fff2", {"unlock": "U"}, risk="ask")

    assert "BLE Bulb" in await BleScanTool().invoke({})
    listed = json.loads(await BleListDevicesTool(user_id=4).invoke({}))
    assert {d["device"]: d["risk"] for d in listed["devices"]} == {"BLE Bulb": "low", "Smart Lock": "ask"}

    assert await BleDeviceCommandTool(user_id=4).invoke({"device": "bulb", "command": "on"}) == "Sent 'on' to BLE Bulb over Bluetooth."
    assert "ble_device_command_ask" in await BleDeviceCommandTool(user_id=4).invoke({"device": "lock", "command": "unlock"})
    assert writes == [("AA:BB:CC:DD:EE:01", "ffe1", b"\xcc\x23\x33")]  # the lock was never written

    assert BleDeviceCommandAskTool.requires_approval is True
    await BleDeviceCommandAskTool(user_id=4).invoke({"device": "lock", "command": "unlock"})
    assert writes[-1] == ("AA:BB:CC:DD:EE:02", "fff2", b"U")
    assert [(e["actuator"], e["source"]) for e in actuator_log.read_log(4)] == [("bluetooth", "assistant"), ("bluetooth", "assistant")]


def test_routes_need_login_and_log_the_users_clicks(writes):
    from xone_agent.server import app

    client = TestClient(app)
    for path in ("/devices/ble/scan", "/devices/ble/devices"):
        assert client.get(path).status_code == 401
    assert client.get("/devices/ble/scan", headers=login_headers(1)).json()["devices"][0]["name"] == "BLE Bulb"
    created = client.post(
        "/devices/ble/devices",
        json={"name": "Smart Lock", "address": "AA:BB:CC:DD:EE:02", "characteristic": "fff2", "commands": {"unlock": "U"}},
        headers=login_headers(1),
    )
    assert created.status_code == 200 and created.json()["risk"] == "ask"
    assert client.get("/devices/ble/devices", headers=login_headers(2)).json() == []
    res = client.post("/devices/ble/devices/smart-lock/send", json={"command": "unlock"}, headers=login_headers(1))
    assert res.json()["result"] == "Sent 'unlock' to Smart Lock over Bluetooth."
    assert actuator_log.read_log(1)[0]["source"] == "user"


def test_decoding_and_reading_validation(writes):
    assert ble_devices.decode_value(bytes.fromhex("2c09"), "int16le", 0.01) == 23.48
    assert ble_devices.decode_value(b"\x55", "uint8") == 85
    assert ble_devices.decode_value(bytes.fromhex("ff7f"), "int16be") == -129
    assert ble_devices.decode_value(b"v1.2\x00", "utf8") == "v1.2"
    with pytest.raises(ValueError, match="needs 2"):
        ble_devices.decode_value(b"\x01", "uint16le")
    with pytest.raises(ValueError, match="Unknown format"):
        ble_devices.upsert(1, "S", "AA:BB:CC:DD:EE:09", "", {}, readings=[{"name": "t", "characteristic": "2a6e", "format": "int128"}])
    with pytest.raises(ValueError, match="different"):
        ble_devices.upsert(1, "S", "AA:BB:CC:DD:EE:09", "", {}, readings=[{"name": "t", "characteristic": "2a6e"}, {"name": "t", "characteristic": "2a6f"}])
    # A pure sensor: readings only, no commands, no write characteristic.
    sensor = ble_devices.upsert(
        1, "Thermo", "AA:BB:CC:DD:EE:09", "", {},
        readings=[{"name": "Temperature", "characteristic": "2A6E", "format": "int16le", "scale": 0.01, "unit": "°C"}],
    )
    assert sensor.commands == {} and sensor.readings[0]["name"] == "temperature"


async def test_assistant_reads_sensors(writes, monkeypatch):
    ble_devices.upsert(
        5, "Thermo", "AA:BB:CC:DD:EE:09", "", {},
        readings=[
            {"name": "temperature", "characteristic": "2a6e", "format": "int16le", "scale": 0.01, "unit": "°C", "notify": True},
            {"name": "battery", "characteristic": "2a19", "format": "uint8", "unit": "%"},
        ],
    )
    seen: list = []

    async def fake_read_all(address, readings):
        seen.append([r["name"] for r in readings])
        values = {"temperature": 23.48, "battery": 85}
        return [{"name": r["name"], "unit": r["unit"], "value": values[r["name"]]} for r in readings]

    monkeypatch.setattr(ble_devices, "_read_all", fake_read_all)
    from xone_agent.tools.ble_tools import BleReadSensorTool

    assert await BleReadSensorTool(user_id=5).invoke({"device": "thermo"}) == "Thermo — temperature: 23.48 °C; battery: 85 %"
    assert await BleReadSensorTool(user_id=5).invoke({"device": "thermo", "reading": "battery"}) == "Thermo — battery: 85 %"
    assert "no 'pressure' reading" in await BleReadSensorTool(user_id=5).invoke({"device": "thermo", "reading": "pressure"})
    assert getattr(BleReadSensorTool, "requires_approval", False) is False  # reading changes nothing
    assert seen == [["temperature", "battery"], ["battery"]]
    assert actuator_log.read_log(5)[0]["action"] == "read"


def test_read_route_needs_login(writes, monkeypatch):
    from xone_agent.server import app

    async def fake_read_all(address, readings):
        return [{"name": "battery", "unit": "%", "value": 85}]

    monkeypatch.setattr(ble_devices, "_read_all", fake_read_all)
    ble_devices.upsert(1, "Thermo", "AA:BB:CC:DD:EE:09", "", {}, readings=[{"name": "battery", "characteristic": "2a19"}])
    client = TestClient(app)
    assert client.get("/devices/ble/devices/thermo/read").status_code == 401
    assert client.get("/devices/ble/devices/thermo/read", headers=login_headers(2)).status_code == 404
    res = client.get("/devices/ble/devices/thermo/read", headers=login_headers(1)).json()
    assert res["text"] == "Thermo — battery: 85 %"
