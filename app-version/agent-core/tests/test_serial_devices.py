from __future__ import annotations

import json
import sys

import pytest
from conftest import login_headers
from fastapi.testclient import TestClient

from xone_agent import actuator_log, serial_devices, usb_bridge
from xone_agent.tools.device_tools import SerialDeviceCommandAskTool, SerialDeviceCommandTool, SerialListDevicesTool


@pytest.fixture()
def written(monkeypatch, tmp_path):
    """Fresh data dir; serial writes are recorded instead of touching a COM port."""
    monkeypatch.setenv("XONE_DATA_DIR", str(tmp_path))
    monkeypatch.delenv("XONE_AGENT_TOKEN", raising=False)
    sent: list[tuple] = []

    async def fake_send(port, data, baud_rate=9600, append_newline=True, read_timeout_ms=800):
        sent.append((port, data, baud_rate, append_newline))
        return {"port": port, "sent": data, "response": "OK"}

    monkeypatch.setattr(usb_bridge, "serial_send", fake_send)
    return sent


def test_store_validates_ports_rates_and_is_per_user(written):
    with pytest.raises(ValueError, match="COM port"):
        serial_devices.upsert(1, "Arduino", "COM3; rm -rf /", {"led_on": "LED ON"})
    with pytest.raises(ValueError, match="baud"):
        serial_devices.upsert(1, "Arduino", "COM3", {"led_on": "LED ON"}, baud_rate=12345)
    led = serial_devices.upsert(1, "Arduino LED", "com3", {"LED On": "LED ON", "led_off": "LED OFF"}, baud_rate=115200, risk="low")
    assert led.port == "COM3" and led.commands == {"led-on": "LED ON", "led_off": "LED OFF"}
    assert serial_devices.find(1, "arduino").id == "arduino-led"
    assert serial_devices.find(2, "arduino") is None  # another XONE user's devices are separate


@pytest.mark.skipif(sys.platform != "win32", reason="the COM-port helper is Windows-only")
def test_raw_serial_send_rejects_non_port_names():
    with pytest.raises(ValueError, match="COM port"):
        usb_bridge.serial_send_sync("COM3' ; Remove-Item C:\\x ; '", "hi")
    with pytest.raises(ValueError, match="baud"):
        usb_bridge.serial_send_sync("COM3", "hi", baud_rate=0)


async def test_low_risk_boards_go_directly_and_ask_boards_need_approval(written):
    serial_devices.upsert(4, "Arduino LED", "COM3", {"on": "LED ON", "off": "LED OFF"}, risk="low")
    serial_devices.upsert(4, "Relay Pompa", "COM5", {"on": "R1:1", "off": "R1:0"}, risk="ask", newline=False)

    listed = json.loads(await SerialListDevicesTool(user_id=4).invoke({}))
    assert {d["device"]: d["risk"] for d in listed["devices"]} == {"Arduino LED": "low", "Relay Pompa": "ask"}

    out = await SerialDeviceCommandTool(user_id=4).invoke({"device": "arduino", "command": "on"})
    assert out == "Sent 'on' to Arduino LED (COM3). The board replied: OK"
    assert "serial_device_command_ask" in await SerialDeviceCommandTool(user_id=4).invoke({"device": "relay", "command": "on"})
    assert written == [("COM3", "LED ON", 9600, True)]  # the relay was never switched

    assert SerialDeviceCommandAskTool.requires_approval is True
    assert getattr(SerialDeviceCommandTool, "requires_approval", False) is False
    await SerialDeviceCommandAskTool(user_id=4).invoke({"device": "relay", "command": "off"})
    assert written[-1] == ("COM5", "R1:0", 9600, False)

    log = actuator_log.read_log(4)
    assert [(e["actuator"], e["action"], e["source"]) for e in log] == [("serial", "off", "assistant"), ("serial", "on", "assistant")]


def test_routes_need_login_and_log_the_users_clicks(written):
    from xone_agent.server import app

    client = TestClient(app)
    assert client.get("/devices/serial").status_code == 401
    assert client.get("/devices/serial/devices").status_code == 401
    created = client.post(
        "/devices/serial/devices",
        json={"name": "Relay Pompa", "port": "COM5", "commands": {"on": "R1:1"}, "risk": "ask"},
        headers=login_headers(1),
    )
    assert created.status_code == 200 and created.json()["id"] == "relay-pompa"
    assert client.post("/devices/serial/devices", json={"name": "x", "port": "LPT1", "commands": {"on": "1"}}, headers=login_headers(1)).status_code == 400
    assert client.get("/devices/serial/devices", headers=login_headers(2)).json() == []

    res = client.post("/devices/serial/devices/relay-pompa/send", json={"command": "on"}, headers=login_headers(1))
    assert res.json()["result"].startswith("Sent 'on' to Relay Pompa")
    raw = client.post("/devices/serial/send", json={"port": "COM7", "data": "PING"}, headers=login_headers(1))
    assert raw.status_code == 200
    entries = actuator_log.read_log(1)
    assert [(e["action"], e["source"]) for e in entries[:2]] == [("send", "user"), ("on", "user")]
