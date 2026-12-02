from __future__ import annotations

import hashlib
import hmac
import json

import pytest
from conftest import login_headers
from fastapi.testclient import TestClient

from xone_agent import whatsapp_client
from xone_agent.server import app


@pytest.fixture()
def isolated_whatsapp(monkeypatch, tmp_path):
    """A fresh data dir and in-memory keyring for whatsapp_client, so tests never touch the
    real OS credential store or another test's leftover routing index."""
    monkeypatch.setenv("XONE_DATA_DIR", str(tmp_path))
    store: dict[int, str] = {}
    monkeypatch.setattr(
        "xone_agent.whatsapp_client.keyring.set_password",
        lambda service, name, value: store.__setitem__(name, value),
    )
    monkeypatch.setattr(
        "xone_agent.whatsapp_client.keyring.get_password",
        lambda service, name: store.get(name),
    )
    monkeypatch.setattr(
        "xone_agent.whatsapp_client.keyring.delete_password",
        lambda service, name: store.pop(name, None),
    )
    return tmp_path


def _sign(secret: str, body: bytes) -> str:
    return "sha256=" + hmac.new(secret.encode(), body, hashlib.sha256).hexdigest()


def test_signature_verification(isolated_whatsapp):
    body = b'{"a":1}'
    sig = _sign("SECRET", body)
    assert whatsapp_client.verify_signature("SECRET", body, sig)
    assert not whatsapp_client.verify_signature("WRONG", body, sig)
    assert not whatsapp_client.verify_signature("SECRET", b'{"a":2}', sig)
    assert not whatsapp_client.verify_signature("SECRET", body, None)
    assert not whatsapp_client.verify_signature("SECRET", body, "not-sha256=abc")


def test_routing_index_and_credential_lifecycle(isolated_whatsapp):
    assert whatsapp_client.status(1) == {"configured": False, "display_phone_number": ""}
    whatsapp_client.save_credentials(1, "PNID1", "TOKEN", "SECRET", "verify-xyz", "+628123")
    assert whatsapp_client.status(1) == {"configured": True, "display_phone_number": "+628123"}
    assert whatsapp_client.route_for_phone_number_id("PNID1") == 1
    assert whatsapp_client.route_for_verify_token("verify-xyz")
    assert not whatsapp_client.route_for_verify_token("someone-elses-token")

    # user 2 never sees user 1's config
    assert whatsapp_client.status(2) == {"configured": False, "display_phone_number": ""}

    whatsapp_client.clear_credentials(1)
    assert whatsapp_client.status(1) == {"configured": False, "display_phone_number": ""}
    assert whatsapp_client.route_for_phone_number_id("PNID1") is None
    assert not whatsapp_client.route_for_verify_token("verify-xyz")


def test_inbound_message_dedup_and_listing(isolated_whatsapp):
    whatsapp_client.record_inbound_message(1, "wamid.AAA", "16505551234", "hello")
    whatsapp_client.record_inbound_message(1, "wamid.AAA", "16505551234", "hello-dup-ignored")
    whatsapp_client.record_inbound_message(1, "wamid.BBB", "16505551234", "second")
    items = whatsapp_client.list_messages(1)
    assert [m["id"] for m in items] == ["wamid.BBB", "wamid.AAA"]
    assert items[1]["text"] == "hello"  # the duplicate write never overwrote the original


def test_resolve_contact_treats_phone_numbers_as_is(isolated_whatsapp):
    number, candidates = whatsapp_client.resolve_contact(1, "+6281234567890")
    assert number == "+6281234567890" and candidates == []


def test_routes_require_login(isolated_whatsapp):
    client = TestClient(app)
    assert client.get("/whatsapp/status").status_code == 401
    assert client.post("/whatsapp/send", json={"to": "x", "text": "hi"}).status_code == 401


def test_credentials_and_send_route(isolated_whatsapp, monkeypatch):
    client = TestClient(app, headers=login_headers(1))
    assert client.get("/whatsapp/status").json() == {"configured": False, "display_phone_number": ""}

    res = client.post(
        "/whatsapp/credentials",
        json={
            "phone_number_id": "PNID1",
            "access_token": "TOKEN",
            "app_secret": "SECRET",
            "verify_token": "verify-xyz",
            "display_phone_number": "+628123",
        },
    )
    assert res.status_code == 200
    assert client.get("/whatsapp/status").json()["configured"] is True

    # /send with no resolvable contact and no plausible phone number -> 400, no real HTTP call made
    res = client.post("/whatsapp/send", json={"to": "Someone Unknown", "text": "hi"})
    assert res.status_code == 400

    # /send to a raw phone number does attempt the real Graph API call; stub it out
    sent = {}

    async def fake_send_text(user_id, to, body):
        sent["to"], sent["body"] = to, body

    monkeypatch.setattr(whatsapp_client, "send_text", fake_send_text)
    res = client.post("/whatsapp/send", json={"to": "+6281234567890", "text": "hi there"})
    assert res.status_code == 200 and sent == {"to": "+6281234567890", "body": "hi there"}

    client.request("DELETE", "/whatsapp/credentials")
    assert client.get("/whatsapp/status").json()["configured"] is False


def test_webhook_verify_and_signature(isolated_whatsapp):
    whatsapp_client.save_credentials(1, "PNID1", "TOKEN", "SECRET", "verify-xyz")
    anon = TestClient(app)  # Meta's calls carry no XONE login token at all

    ok = anon.get("/whatsapp/webhook", params={"hub.mode": "subscribe", "hub.verify_token": "verify-xyz", "hub.challenge": "abc123"})
    assert ok.status_code == 200 and ok.text == "abc123"

    bad = anon.get("/whatsapp/webhook", params={"hub.mode": "subscribe", "hub.verify_token": "wrong", "hub.challenge": "abc123"})
    assert bad.status_code == 403

    body = json.dumps(
        {
            "entry": [
                {
                    "changes": [
                        {
                            "value": {
                                "metadata": {"phone_number_id": "PNID1"},
                                "messages": [{"id": "wamid.1", "from": "16505551234", "type": "text", "text": {"body": "hi there"}}],
                            }
                        }
                    ]
                }
            ]
        }
    ).encode()

    # Tampered/wrong-secret signature -> rejected BEFORE anything is recorded.
    bad_sig = anon.post(
        "/whatsapp/webhook", content=body, headers={"content-type": "application/json", "x-hub-signature-256": "sha256=deadbeef"}
    )
    assert bad_sig.status_code == 401
    assert whatsapp_client.list_messages(1) == []

    valid = anon.post(
        "/whatsapp/webhook", content=body, headers={"content-type": "application/json", "x-hub-signature-256": _sign("SECRET", body)}
    )
    assert valid.status_code == 200
    messages = whatsapp_client.list_messages(1)
    assert len(messages) == 1 and messages[0]["id"] == "wamid.1" and messages[0]["text"] == "hi there"


def test_whatsapp_tools_ask_before_guessing(isolated_whatsapp):
    import asyncio

    from xone_agent.tools.whatsapp_tools import ComposeWhatsAppMessageTool, ReadWhatsAppTool

    whatsapp_client.record_inbound_message(1, "wamid.1", "16505551234", "hello")
    out = asyncio.run(ReadWhatsAppTool(user_id=1).run({}))
    assert "16505551234" in out and "hello" in out

    out_empty = asyncio.run(ReadWhatsAppTool(user_id=2).run({}))
    assert "No WhatsApp messages found." == out_empty

    assert "Error" in asyncio.run(ComposeWhatsAppMessageTool().run({"to": "a"}))
    assert "review and send" in asyncio.run(ComposeWhatsAppMessageTool().run({"to": "a", "content": "hi"}))
