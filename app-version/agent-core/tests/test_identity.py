"""agent-core takes the user from a verified XONE login token, never from a claimed user_id."""

from __future__ import annotations

import httpx
import pytest
from conftest import login_headers
from fastapi.testclient import TestClient

from xone_agent import identity
from xone_agent.server import app


@pytest.fixture()
def client(monkeypatch, tmp_path):
    monkeypatch.delenv("XONE_AGENT_TOKEN", raising=False)
    monkeypatch.setenv("XONE_DATA_DIR", str(tmp_path))
    return TestClient(app)


def test_per_user_endpoints_need_a_valid_login(client):
    assert client.get("/tasks").status_code == 401
    assert client.get("/tasks", headers={"Authorization": "Bearer forged"}).status_code == 401
    assert client.get("/email/accounts").status_code == 401
    assert client.get("/telegram/status").status_code == 401
    assert client.post("/chat", json={"message": "hi"}).status_code == 401
    assert client.get("/tasks", headers=login_headers(1)).status_code == 200


def test_a_claimed_user_id_cannot_reach_someone_elses_data(client):
    client.post("/tasks", json={"title": "Rahasia milik 1"}, headers=login_headers(1))
    # User 2 asks for user 1's tasks the old way (query param + body field): ignored.
    seen = client.get("/tasks", params={"user_id": 1}, headers=login_headers(2)).json()
    assert seen == []
    client.post("/tasks", json={"title": "milik 2", "user_id": 1}, headers=login_headers(2))
    assert [t["title"] for t in client.get("/tasks", headers=login_headers(1)).json()] == ["Rahasia milik 1"]
    assert [t["title"] for t in client.get("/tasks", headers=login_headers(2)).json()] == ["milik 2"]


def test_no_shared_default_bucket():
    from xone_agent import tasks_store

    with pytest.raises(PermissionError):
        tasks_store.list_tasks(None)


async def test_verified_tokens_are_cached_and_survive_a_server_blip(fake_xone_server, monkeypatch):
    assert await identity.user_id_for_token("login-u5") == 5
    assert await identity.user_id_for_token("login-u5") == 5
    assert fake_xone_server == ["login-u5"]  # second answer came from the cache

    def down(request: httpx.Request) -> httpx.Response:
        raise httpx.ConnectError("xone_server restarting")

    monkeypatch.setattr(identity, "_transport", httpx.MockTransport(down))
    monkeypatch.setattr(identity, "_RECHECK_AFTER_S", 0)
    assert await identity.user_id_for_token("login-u5") == 5  # known token keeps working
    with pytest.raises(Exception) as exc:
        await identity.user_id_for_token("login-u6")  # never verified: refused
    assert getattr(exc.value, "status_code", None) == 503
