from __future__ import annotations

import json
import subprocess

import pytest

from xone_agent import usb_bridge
from xone_agent.mobile_bridge import bridge
from xone_agent.tools.device_tools import (
    AdbPairMobileTool,
    ListAdbDevicesTool,
    ListSerialPortsTool,
    SerialSendTool,
)


def test_list_adb_devices_parses_output(monkeypatch):
    monkeypatch.setattr(usb_bridge, "find_adb_executable", lambda: "adb")
    sample = "List of devices attached\nRZ8T12345\tdevice product:a53 model:SM_A536E transport_id:1\n"
    monkeypatch.setattr(
        subprocess,
        "run",
        lambda *a, **kw: subprocess.CompletedProcess(a[0], 0, stdout=sample, stderr=""),
    )
    devs = usb_bridge.list_adb_devices_sync()
    assert len(devs) == 1
    assert devs[0].serial == "RZ8T12345"
    assert devs[0].state == "device"
    assert devs[0].model == "SM_A536E"


def test_pair_adb_mobile_runs_reverse_and_view(monkeypatch, tmp_path):
    monkeypatch.setenv("XONE_DATA_DIR", str(tmp_path))
    monkeypatch.setattr(usb_bridge, "find_adb_executable", lambda: "adb")
    monkeypatch.setattr(
        usb_bridge,
        "list_adb_devices_sync",
        lambda: [usb_bridge.AdbDeviceInfo(serial="RZ8T12345", state="device", model="Pixel")],
    )
    calls: list[list[str]] = []

    def fake_run(argv, capture_output=True, text=True, timeout=10):
        calls.append(list(argv))
        return subprocess.CompletedProcess(argv, 0, stdout="", stderr="")

    monkeypatch.setattr(subprocess, "run", fake_run)
    try:
        res = usb_bridge.pair_adb_mobile_sync(1, mode="qr", open_browser=True)
        assert res["active"] is True
        assert res["serial"] == "RZ8T12345"
        assert res["usb_url"].startswith(f"http://127.0.0.1:{res['port']}/m?")
        assert res["opened_on_phone"] is True
        assert any("reverse" in c for c in calls)
        assert any("android.intent.action.VIEW" in c for c in calls)
    finally:
        bridge.shutdown()


@pytest.mark.asyncio
async def test_usb_device_tools(monkeypatch):
    monkeypatch.setattr(
        usb_bridge,
        "list_adb_devices",
        lambda: _async_val([usb_bridge.AdbDeviceInfo(serial="DEV1", state="device", model="Pixel")]),
    )
    monkeypatch.setattr(
        usb_bridge,
        "list_serial_ports",
        lambda: _async_val([usb_bridge.SerialPortInfo(port="COM3", description="USB-SERIAL CH340 (COM3)")]),
    )
    monkeypatch.setattr(
        usb_bridge,
        "pair_adb_mobile",
        lambda user_id, serial=None, mode="scan", open_browser=True: _async_val({"active": True, "serial": "DEV1", "user": user_id}),
    )

    adb_res = json.loads(await ListAdbDevicesTool().run())
    assert adb_res["devices"][0]["serial"] == "DEV1"

    pair_res = json.loads(await AdbPairMobileTool(user_id=4).invoke({"mode": "scan"}))
    assert pair_res["active"] is True and pair_res["user"] == 4

    ser_res = json.loads(await ListSerialPortsTool().run())
    assert ser_res["ports"][0]["port"] == "COM3"

    staged = json.loads(await SerialSendTool().run(port="COM3", data="LED_ON", baud_rate=115200))
    assert staged["ui_action"] == "serial_send"
    assert staged["port"] == "COM3"
    assert staged["baud_rate"] == 115200


async def _async_val(val):
    return val
