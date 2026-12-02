from __future__ import annotations

import json
import re
import socket
import threading
from pathlib import Path

import httpx
import pytest
from conftest import login_headers
from fastapi.testclient import TestClient

from xone_agent import actuator_log, smarthome
from xone_agent.tools.smarthome_tools import (
    LOW_RISK,
    MqttPublishTool,
    SmartHomeControlTool,
    SmartHomeGetStateTool,
    SmartHomeListDevicesTool,
    is_low_risk,
)


@pytest.fixture()
def secrets(monkeypatch, tmp_path):
    """An in-memory keyring and a fresh data dir."""
    monkeypatch.setenv("XONE_DATA_DIR", str(tmp_path))
    monkeypatch.delenv("XONE_AGENT_TOKEN", raising=False)
    store: dict[str, str] = {}
    monkeypatch.setattr(smarthome, "set_api_key", lambda k, v: store.__setitem__(k, v))
    monkeypatch.setattr(smarthome, "get_api_key", lambda k: store.get(k))
    monkeypatch.setattr(smarthome, "clear_api_key", lambda k: store.pop(k, None))
    return store


def test_smarthome_config_persistence(secrets):
    cfg = smarthome.save_config(
        1,
        ha_url="http://homeassistant.local:8123/",
        ha_token="ha-secret-token",
        mqtt_host="192.168.1.20",
        mqtt_port=1883,
        mqtt_username="xone",
        mqtt_password="pw",
    )
    assert cfg["ha_url"] == "http://homeassistant.local:8123"
    assert cfg["ha_configured"] is True
    assert cfg["mqtt_configured"] is True
    assert cfg["mqtt_has_password"] is True


def test_settings_and_tokens_are_per_xone_user(secrets):
    smarthome.save_config(1, ha_url="http://ha.local:8123", ha_token="tok-of-user-1")
    assert smarthome.public_config(1)["ha_configured"] is True
    other = smarthome.public_config(2)
    assert other["ha_configured"] is False and other["ha_url"] == ""
    assert smarthome.get_ha_token(2) is None
    with pytest.raises(PermissionError):
        smarthome.load_config(None)


def test_old_shared_settings_move_to_the_first_user(secrets, tmp_path):
    (tmp_path / "smarthome.json").write_text(json.dumps({"ha_url": "http://old.local:8123"}), encoding="utf-8")
    secrets["smarthome_ha"] = "old-token"
    assert smarthome.public_config(7)["ha_configured"] is True
    assert not (tmp_path / "smarthome.json").exists() and "smarthome_ha" not in secrets
    assert smarthome.get_ha_token(7) == "old-token"
    assert smarthome.public_config(8)["ha_configured"] is False  # nobody else inherits it


async def test_ha_list_and_call_service(secrets):
    smarthome.save_config(1, ha_url="http://ha.local:8123", ha_token="ha-tok")

    def handler(request: httpx.Request) -> httpx.Response:
        assert request.headers["authorization"] == "Bearer ha-tok"
        if request.url.path == "/api/states":
            return httpx.Response(
                200,
                json=[
                    {"entity_id": "light.living_room", "state": "on", "attributes": {"friendly_name": "Living Room"}},
                    {"entity_id": "sensor.temp", "state": "24.5", "attributes": {"friendly_name": "Temp"}},
                ],
            )
        if request.url.path == "/api/services/light/turn_off":
            sent = json.loads(request.content.decode("utf-8"))
            assert sent["entity_id"] == "light.living_room"
            return httpx.Response(200, json=[])
        return httpx.Response(404)

    transport = httpx.MockTransport(handler)
    lights = await smarthome.ha_list_states(1, domain="light", transport=transport)
    assert len(lights) == 1
    assert lights[0]["entity_id"] == "light.living_room"

    updated = await smarthome.ha_call_service(1, "light", "turn_off", "light.living_room", transport=transport)
    assert updated == []


def test_mqtt_publish_over_tcp_socket(secrets):
    received: list[bytes] = []
    srv = socket.socket(socket.AF_INET, socket.SOCK_STREAM)
    srv.bind(("127.0.0.1", 0))
    srv.listen(1)
    port = srv.getsockname()[1]

    def broker_loop():
        conn, _ = srv.accept()
        with conn:
            connect_pkt = conn.recv(1024)
            received.append(connect_pkt)
            conn.sendall(b"\x20\x02\x00\x00")  # CONNACK accepted
            pub_pkt = conn.recv(1024)
            received.append(pub_pkt)

    t = threading.Thread(target=broker_loop, daemon=True)
    t.start()
    try:
        smarthome.save_config(1, mqtt_host="127.0.0.1", mqtt_port=port)
        res = smarthome.mqtt_publish_sync(1, "cmnd/lamp1/POWER", "ON")
        t.join(timeout=2)
        assert res["published"] is True
        assert received[0].startswith(b"\x10")
        assert b"cmnd/lamp1/POWER" in received[1]
        assert b"ON" in received[1]
    finally:
        srv.close()


def test_risk_tiers():
    assert is_low_risk("light", "turn_on", "light.desk")
    assert is_low_risk("media_player", "volume_set", "media_player.tv")
    assert is_low_risk("media_player", "select_source", "media_player.tv")  # TV input / app
    assert not is_low_risk("media_player", "play_media", "media_player.tv")  # arbitrary media URLs still ask
    assert not is_low_risk("lock", "unlock", "lock.front_door")
    assert not is_low_risk("cover", "open_cover", "cover.garage")
    assert not is_low_risk("switch", "turn_on", "switch.heater")
    assert not is_low_risk("climate", "set_temperature", "climate.ac")
    assert not is_low_risk("light", "turn_on", "lock.front_door")  # service domain must match the entity


async def test_agent_tools_apply_low_risk_and_stage_the_rest(secrets, monkeypatch):
    calls: list[tuple] = []

    async def fake_call(user_id, domain, service, entity_id=None, data=None, transport=None):
        calls.append((user_id, domain, service, entity_id, data))
        return []

    monkeypatch.setattr(smarthome, "ha_call_service", fake_call)
    monkeypatch.setattr(smarthome, "ha_list_states", lambda uid, domain=None: _async_val([{"entity_id": "light.desk", "state": "off", "friendly_name": "Desk"}]))
    monkeypatch.setattr(smarthome, "ha_get_state", lambda uid, entity_id: _async_val({"entity_id": entity_id, "state": "off"}))

    listed = json.loads(await SmartHomeListDevicesTool(user_id=3).invoke({"domain": "light"}))
    assert listed["entities"][0]["entity_id"] == "light.desk"
    state = json.loads(await SmartHomeGetStateTool(user_id=3).invoke({"entity_id": "light.desk"}))
    assert state["state"] == "off"

    done = await SmartHomeControlTool(user_id=3).invoke({"domain": "light", "service": "turn_on", "entity_id": "light.desk", "data": {"brightness_pct": 40}})
    assert done == "Done: light.turn_on on light.desk."
    assert calls == [(3, "light", "turn_on", "light.desk", {"brightness_pct": 40})]

    staged = json.loads(await SmartHomeControlTool(user_id=3).invoke({"domain": "lock", "service": "unlock", "entity_id": "lock.front_door"}))
    assert staged["ui_action"] == "smarthome_control" and len(calls) == 1  # nothing sent to the lock

    staged_mqtt = json.loads(await MqttPublishTool(user_id=3).invoke({"topic": "cmnd/desk/POWER", "payload": "ON"}))
    assert staged_mqtt["ui_action"] == "mqtt_publish"

    log = actuator_log.read_log(3)
    assert len(log) == 1 and log[0]["actuator"] == "home_assistant" and log[0]["source"] == "assistant" and log[0]["ok"]


def test_routes_need_login_and_are_per_user(secrets, monkeypatch):
    from xone_agent.server import app

    client = TestClient(app)
    assert client.get("/smarthome/config").status_code == 401
    client.post("/smarthome/config", json={"ha_url": "http://ha.local:8123", "ha_token": "t1"}, headers=login_headers(1))
    assert client.get("/smarthome/config", headers=login_headers(1)).json()["ha_configured"] is True
    assert client.get("/smarthome/config", headers=login_headers(2)).json()["ha_configured"] is False

    async def fake_call(user_id, domain, service, entity_id=None, data=None, transport=None):
        assert user_id == 1
        return []

    monkeypatch.setattr(smarthome, "ha_call_service", fake_call)
    res = client.post("/smarthome/ha/service", json={"domain": "lock", "service": "lock", "entity_id": "lock.front"}, headers=login_headers(1))
    assert res.json()["ok"] is True
    entry = actuator_log.read_log(1)[0]
    assert entry["action"] == "lock.lock" and entry["source"] == "user"


def test_desktop_and_agent_core_agree_on_low_risk_actions():
    """The chat skips the confirmation card exactly for what agent-core applies directly."""
    view = Path(__file__).resolve().parents[2] / "desktop" / "src" / "agent" / "AgentView.tsx"
    block = re.search(r"const LOW_RISK_SMARTHOME[^=]*=\s*\{(.*?)\n\};", view.read_text(encoding="utf-8"), re.S)
    assert block, "LOW_RISK_SMARTHOME not found in AgentView.tsx"
    desktop = {
        domain: set(re.findall(r'"([a-z_]+)"', services))
        for domain, services in re.findall(r"(\w+):\s*\[(.*?)\]", block.group(1), re.S)
    }
    assert desktop == {d: set(s) for d, s in LOW_RISK.items()}


async def _async_val(val):
    return val
