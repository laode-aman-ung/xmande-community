from __future__ import annotations

import sys

import pytest
from conftest import login_headers
from fastapi.testclient import TestClient

from xone_agent import pc_control
from xone_agent.server import app
from xone_agent.tools.pc_tools import PcControlTool, PcPowerTool, PcStatusTool


@pytest.fixture(autouse=True)
def data_dir(monkeypatch, tmp_path):
    monkeypatch.setenv("XONE_DATA_DIR", str(tmp_path))
    monkeypatch.delenv("XONE_AGENT_TOKEN", raising=False)


@pytest.fixture()
def fake_pc(monkeypatch):
    """Records actions instead of touching this machine's volume or power."""
    done: list[tuple[str, object]] = []

    def perform(action, value=None):
        if action not in pc_control.ACTIONS:
            raise pc_control.PcControlError(f"Unknown action '{action}'.")
        if action == "set_brightness":
            raise pc_control.PcControlError("This screen's brightness can't be set from Windows.")
        done.append((action, value))
        return f"did {action}"

    monkeypatch.setattr(pc_control, "perform", perform)
    return done


def test_power_actions_are_their_own_tool_and_need_approval():
    low = set(PcControlTool.parameters["properties"]["action"]["enum"])
    power = set(PcPowerTool.parameters["properties"]["action"]["enum"])
    assert {"shutdown", "restart", "sleep", "sign_out"} == power
    assert not low & power
    assert PcPowerTool.requires_approval is True
    assert getattr(PcControlTool, "requires_approval", False) is False


async def test_tools_run_only_their_own_actions_and_log_them(fake_pc):
    assert await PcControlTool(user_id=1).run({"action": "set_volume", "value": 30}) == "did set_volume"
    assert "isn't one of" in await PcControlTool(user_id=1).run({"action": "shutdown"})
    assert "isn't one of" in await PcPowerTool(user_id=1).run({"action": "mute"})
    assert await PcPowerTool(user_id=1).run({"action": "restart"}) == "did restart"
    assert "Error: This screen" in await PcControlTool(user_id=1).run({"action": "set_brightness", "value": 50})
    assert fake_pc == [("set_volume", 30), ("restart", None)]

    log = pc_control.read_log(1)
    assert [(e["action"], e["ok"], e["source"]) for e in log] == [
        ("set_brightness", False, "assistant"),
        ("restart", True, "assistant"),
        ("set_volume", True, "assistant"),
    ]
    assert pc_control.read_log(2) == []  # another XONE user's log is separate


def test_routes_need_login_and_log_the_users_clicks(fake_pc):
    client = TestClient(app)
    assert client.post("/actuators/pc", json={"action": "mute"}).status_code == 401
    assert client.post("/actuators/pc", json={"action": "mute"}, headers=login_headers(5)).json() == {"result": "did mute"}
    assert client.post("/actuators/pc", json={"action": "explode"}, headers=login_headers(5)).status_code == 400
    entries = client.get("/actuators/log", headers=login_headers(5)).json()
    assert entries[0]["action"] == "explode" and entries[0]["ok"] is False
    assert entries[1]["action"] == "mute" and entries[1]["source"] == "user"


@pytest.mark.skipif(sys.platform != "win32", reason="reads this Windows PC's real status")
async def test_status_reads_this_pc():
    out = await PcStatusTool().run({})
    assert out.startswith("This PC:")
