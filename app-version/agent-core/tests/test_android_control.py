from __future__ import annotations

import json

import pytest
from conftest import login_headers
from fastapi.testclient import TestClient

from xone_agent import actuator_log, android_control
from xone_agent.tools.android_tools import AndroidControlTool, AndroidPowerTool
from xone_agent.usb_bridge import AdbDeviceInfo


@pytest.fixture()
def phone(monkeypatch, tmp_path):
    """One authorized phone; every adb call is recorded instead of run."""
    monkeypatch.setenv("XONE_DATA_DIR", str(tmp_path))
    monkeypatch.delenv("XONE_AGENT_TOKEN", raising=False)
    calls: list[list[str]] = []
    devices = [AdbDeviceInfo(serial="R58N", state="device", model="Galaxy")]

    def fake_run(serial, args, timeout=20):
        calls.append([serial, *args])
        if args[0] == "pull":
            open(args[2], "wb").write(b"png")
        return ""

    monkeypatch.setattr(android_control, "list_adb_devices_sync", lambda: devices)
    monkeypatch.setattr(android_control, "_run", fake_run)
    return calls, devices


def test_only_reboot_needs_approval_and_there_is_no_raw_shell():
    assert [a for a, (risk, _) in android_control.ACTIONS.items() if risk == "power"] == ["reboot"]
    assert not {"shell", "install", "uninstall", "call"} & set(android_control.ACTIONS)
    assert AndroidPowerTool.requires_approval is True
    assert getattr(AndroidControlTool, "requires_approval", False) is False


def test_values_are_validated_and_quoted_for_the_phone_shell(phone):
    calls, _ = phone
    android_control.perform(1, "R58N", "open_url", "https://example.com/?q=1;reboot")
    assert calls[-1] == ["R58N", "shell", "am start -a android.intent.action.VIEW -d 'https://example.com/?q=1;reboot'"]
    with pytest.raises(android_control.AndroidError, match="http"):
        android_control.perform(1, "R58N", "open_url", "javascript:alert(1)")
    android_control.perform(1, "R58N", "dial", "+62 812-3456")
    assert calls[-1][-1] == "am start -a android.intent.action.DIAL -d tel:+628123456"
    with pytest.raises(android_control.AndroidError, match="phone number"):
        android_control.perform(1, "R58N", "dial", "123; reboot")
    with pytest.raises(android_control.AndroidError, match="File not found"):
        android_control.perform(1, "R58N", "send_file", "C:/nope/missing.bin")


def test_screenshots_land_in_the_users_folder(phone, tmp_path):
    out = android_control.perform(7, "R58N", "screenshot")
    shots = list((tmp_path / "android" / "u7").glob("xone_shot_*.png"))
    assert len(shots) == 1 and str(shots[0]) in out
    assert phone[0][-1][-1].startswith("rm -f /sdcard/xone_shot_")  # cleaned up on the phone


def test_phone_selection(phone):
    _, devices = phone
    assert android_control.resolve_serial(None) == "R58N"
    with pytest.raises(android_control.AndroidError, match="isn't connected"):
        android_control.resolve_serial("OTHER")
    devices.append(AdbDeviceInfo(serial="X2", state="device"))
    with pytest.raises(android_control.AndroidError, match="More than one"):
        android_control.resolve_serial(None)
    devices.clear()
    with pytest.raises(android_control.AndroidError, match="No phone connected"):
        android_control.resolve_serial(None)


async def test_tools_run_only_their_own_actions_and_log(phone):
    calls, _ = phone
    assert await AndroidControlTool(user_id=2).invoke({"action": "play_pause"}) == "Pressed play pause on the phone."
    assert "isn't one of" in await AndroidControlTool(user_id=2).invoke({"action": "reboot"})
    assert await AndroidPowerTool(user_id=2).invoke({"action": "reboot"}) == "The phone is restarting."
    assert calls[-1] == ["R58N", "reboot"]
    log = actuator_log.read_log(2)
    assert [(e["actuator"], e["action"], e["source"]) for e in log] == [("android", "reboot", "assistant"), ("android", "play_pause", "assistant")]


def test_routes_need_login(phone):
    from xone_agent.server import app

    client = TestClient(app)
    for path in ("/devices/android", "/devices/adb", "/mobile/inbox", "/mobile/pairing/status"):
        assert client.get(path).status_code == 401, path
    assert client.post("/devices/android/action", json={"action": "wake"}).status_code == 401
    res = client.post("/devices/android/action", json={"action": "wake"}, headers=login_headers(1))
    assert res.json() == {"result": "Woke the phone's screen."}
    assert client.post("/devices/android/action", json={"action": "format"}, headers=login_headers(1)).status_code == 400
    assert actuator_log.read_log(1)[1]["source"] == "user"


def test_wifi_pairing_validates_and_never_logs_the_code(monkeypatch, tmp_path):
    monkeypatch.setenv("XONE_DATA_DIR", str(tmp_path))
    monkeypatch.delenv("XONE_AGENT_TOKEN", raising=False)
    calls: list[list[str]] = []

    def fake_global(args, timeout=20):
        calls.append(args)
        if args[0] == "pair":
            return "Successfully paired to 192.168.1.40:37011"
        if args[0] == "connect":
            return "connected to 192.168.1.40:41555"
        return ""

    monkeypatch.setattr(android_control, "_adb_global", fake_global)
    with pytest.raises(android_control.AndroidError, match="6 digits"):
        android_control.pair_wifi("192.168.1.40", 37011, "12ab")
    with pytest.raises(android_control.AndroidError, match="isn't an IP"):
        android_control.connect_wifi("1.2.3.4; reboot", 5555)
    with pytest.raises(android_control.AndroidError, match="port"):
        android_control.connect_wifi("192.168.1.40", 70000)

    from xone_agent.server import app

    client = TestClient(app)
    assert client.post("/devices/android/wifi/pair", json={"host": "192.168.1.40", "port": 37011, "code": "123456"}).status_code == 401
    paired = client.post("/devices/android/wifi/pair", json={"host": "192.168.1.40", "port": 37011, "code": "123456"}, headers=login_headers(1))
    assert paired.status_code == 200
    connected = client.post("/devices/android/wifi/connect", json={"host": "192.168.1.40", "port": 41555}, headers=login_headers(1))
    assert connected.json()["result"] == "Connected to the phone over Wi-Fi (192.168.1.40:41555)."
    assert calls == [["pair", "192.168.1.40:37011", "123456"], ["connect", "192.168.1.40:41555"]]
    assert client.post("/devices/android/wifi/disconnect", json={"serial": "R58N"}, headers=login_headers(1)).status_code == 400
    assert "123456" not in json.dumps(actuator_log.read_log(1))  # the pairing code never lands in the log
