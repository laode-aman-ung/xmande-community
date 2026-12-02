from __future__ import annotations

import json

import httpx
import pytest
from fastapi.testclient import TestClient

from xone_agent import email_client, google_oauth
from xone_agent.text_utils import html_to_text
from xone_agent.tools import web_tools
from xone_agent.tools.email_tools import ComposeEmailTool, ReadEmailTool
from xone_agent.tools.web_tools import FetchUrlTool, WeatherTool, WebSearchTool


@pytest.fixture()
def isolated_accounts(monkeypatch, tmp_path):
    """A fresh data dir and in-memory keyrings for email_client + google_oauth, so tests
    never touch the real OS credential store — including the legacy single-slot keys
    (config.get_api_key/set_api_key/clear_api_key) that _migrate_legacy reads on every
    list_accounts call; without faking those too, a real pre-existing account on this
    machine would get migrated into (and pollute) every test that uses this fixture."""
    monkeypatch.setenv("XONE_DATA_DIR", str(tmp_path))
    store: dict[tuple[str, int, str], object] = {}
    legacy_store: dict[str, str] = {}

    def fake_get(key: str) -> str | None:
        return legacy_store.get(key)

    def fake_set(key: str, value: str) -> None:
        legacy_store[key] = value

    def fake_clear(key: str) -> None:
        legacy_store.pop(key, None)

    import xone_agent.config as config_module

    monkeypatch.setattr(config_module, "get_api_key", fake_get)
    monkeypatch.setattr(config_module, "set_api_key", fake_set)
    monkeypatch.setattr(config_module, "clear_api_key", fake_clear)
    # google_oauth imported these at module load time, so it holds its own bound
    # reference — patching config_module above doesn't reach it; patch it directly too.
    monkeypatch.setattr(google_oauth, "get_api_key", fake_get)
    monkeypatch.setattr(google_oauth, "set_api_key", fake_set)
    monkeypatch.setattr(google_oauth, "clear_api_key", fake_clear)

    monkeypatch.setattr(email_client, "_set_secret", lambda uid, aid, pw: store.__setitem__(("email", uid, aid), pw))
    monkeypatch.setattr(email_client, "_get_secret", lambda uid, aid: store.get(("email", uid, aid), ""))
    monkeypatch.setattr(email_client, "_delete_secret", lambda uid, aid: store.pop(("email", uid, aid), None))

    monkeypatch.setattr(google_oauth, "_set_secret", lambda uid, aid, tok: store.__setitem__(("google", uid, aid), tok))
    monkeypatch.setattr(google_oauth, "_get_secret", lambda uid, aid: store.get(("google", uid, aid)))
    monkeypatch.setattr(google_oauth, "_delete_secret", lambda uid, aid: store.pop(("google", uid, aid), None))
    return tmp_path


def test_html_to_text_drops_scripts():
    title, text = html_to_text("<html><head><title>Hai</title><script>evil()</script></head><body><p>Satu</p><p>Dua</p></body></html>")
    assert title == "Hai" and "evil" not in text and "Satu" in text and "Dua" in text


@pytest.mark.asyncio
async def test_web_search(monkeypatch):
    monkeypatch.setattr(web_tools, "_ddgs_search", lambda q, n: [{"title": "Kurs", "href": "https://x.test", "body": "16.000"}])
    out = await WebSearchTool().run({"query": "kurs dolar"})
    assert "Kurs" in out and "https://x.test" in out


@pytest.mark.asyncio
async def test_fetch_url_refuses_local_and_private_hosts():
    tool = FetchUrlTool()
    for url in ("http://127.0.0.1:8765/fs/read?path=x", "http://localhost/", "http://192.168.1.1/", "file:///C:/x"):
        out = await tool.run({"url": url})
        assert out.startswith(("Refused", "Error")), url


@pytest.mark.asyncio
async def test_fetch_url_blocks_redirect_to_localhost(monkeypatch):
    async def public(host):
        return host == "example.com"

    monkeypatch.setattr(web_tools, "_is_public_host", public)

    def handler(request: httpx.Request) -> httpx.Response:
        return httpx.Response(302, headers={"location": "http://127.0.0.1:8765/fs/read"})

    out = await FetchUrlTool(transport=httpx.MockTransport(handler)).run({"url": "https://example.com/a"})
    assert out.startswith("Refused")


@pytest.mark.asyncio
async def test_fetch_url_reads_html(monkeypatch):
    async def public(host):
        return True

    monkeypatch.setattr(web_tools, "_is_public_host", public)

    def handler(request: httpx.Request) -> httpx.Response:
        return httpx.Response(200, html="<title>Berita</title><p>Isi berita</p>")

    out = await FetchUrlTool(transport=httpx.MockTransport(handler)).run({"url": "https://example.com/"})
    assert "Berita" in out and "Isi berita" in out


@pytest.mark.asyncio
async def test_weather():
    def handler(request: httpx.Request) -> httpx.Response:
        if "geocoding" in request.url.host:
            name = request.url.params["name"]
            if name == "Antahberantah":
                return httpx.Response(200, json={})
            return httpx.Response(200, json={"results": [{"name": "Gorontalo", "admin1": "Gorontalo", "country": "Indonesia", "latitude": 0.5, "longitude": 123.0}]})
        return httpx.Response(
            200,
            json={
                "current": {"temperature_2m": 29.1, "relative_humidity_2m": 75, "weather_code": 2, "wind_speed_10m": 8},
                "daily": {"time": ["2026-11-28"], "weather_code": [61], "temperature_2m_min": [24], "temperature_2m_max": [31], "precipitation_probability_max": [70]},
            },
        )

    tool = WeatherTool(transport=httpx.MockTransport(handler))
    out = await tool.run({"location": "Gorontalo"})
    assert "Gorontalo, Gorontalo, Indonesia" in out and "partly cloudy" in out and "rain chance 70%" in out
    assert "NOT FOUND" in await tool.run({"location": "Antahberantah"})


# --- email -------------------------------------------------------------------


def test_build_account_presets():
    acc = email_client.build_account("gmail", " me@gmail.com ", "abcd efgh ijkl mnop")
    assert acc.imap_host == "imap.gmail.com" and acc.smtp_port == 465 and acc.password == "abcdefghijklmnop"
    with pytest.raises(ValueError):
        email_client.build_account("custom", "me@x.id", "pw")
    custom = email_client.build_account("custom", "me@x.id", "pw", imap_host="mail.x.id", imap_port=993, smtp_host="mail.x.id", smtp_port=587)
    assert custom.provider == "custom" and custom.smtp_port == 587


class _FakeImap:
    HEADERS = b"From: Budi <budi@x.id>\r\nSubject: Rapat besok\r\nDate: Fri, 27 Nov 2026 10:00:00 +0700\r\n\r\n"
    FULL = (
        b"From: Budi <budi@x.id>\r\nTo: me@x.id\r\nSubject: Rapat besok\r\nMessage-ID: <m1@x.id>\r\n"
        b"Content-Type: text/html; charset=utf-8\r\n\r\n<p>Jam 9 di kantor</p>"
    )

    def __init__(self, *args, **kwargs):
        self.selected = None

    def login(self, user, password):
        if password != "good":
            import imaplib

            raise imaplib.IMAP4.error("auth")

    def select(self, box, readonly=False):
        self.selected = box

    def uid(self, command, *args):
        if command == "SEARCH":
            return "OK", [b"5 7"]
        spec = args[1]
        if "HEADER.FIELDS" in spec:
            return "OK", [(b"1 (UID 5 FLAGS (\\Seen) BODY[HEADER] {10}", self.HEADERS), b")", (b"2 (UID 7 FLAGS () BODY[HEADER] {10}", self.HEADERS), b")"]
        return "OK", [(b"1 (UID 7 BODY[] {10}", self.FULL), b")"]

    def logout(self):
        pass


@pytest.mark.asyncio
async def test_email_list_read_and_tools(monkeypatch):
    monkeypatch.setattr(email_client.imaplib, "IMAP4_SSL", _FakeImap)
    acc = email_client.build_account("gmail", "me@gmail.com", "good")
    msgs = email_client.list_messages(acc)
    assert [m["uid"] for m in msgs] == ["7", "5"] and msgs[0]["unread"] and not msgs[1]["unread"]
    assert msgs[0]["from_name"] == "Budi" and msgs[0]["subject"] == "Rapat besok"
    full = email_client.read_message(acc, "7")
    assert full["body"] == "Jam 9 di kantor" and full["message_id"] == "<m1@x.id>"

    with pytest.raises(email_client.EmailAuthError):
        email_client.list_messages(email_client.build_account("gmail", "me@gmail.com", "bad"))

    # 0 accounts connected
    monkeypatch.setattr(email_client, "list_accounts", lambda uid: [])
    assert "No email account connected" in await ReadEmailTool(user_id=2).run({})

    # exactly 1 account: works without 'account', and ignores a mismatched hint (never guesses
    # wrong among options because there IS no other option)
    monkeypatch.setattr(email_client, "list_accounts", lambda uid: [acc] if uid == 1 else [])
    assert "uid 7" in await ReadEmailTool(user_id=1).run({})
    assert "Jam 9 di kantor" in await ReadEmailTool(user_id=1).run({"uid": "7"})
    assert "uid 7" in await ReadEmailTool(user_id=1).run({"account": "someone-else@x.id"})

    # 2 accounts connected: must ask, never guess
    acc2 = email_client.build_account("yahoo", "work@yahoo.com", "good2")
    monkeypatch.setattr(email_client, "list_accounts", lambda uid: [acc, acc2] if uid == 1 else [])
    ask = await ReadEmailTool(user_id=1).run({})
    assert "me@gmail.com" in ask and "work@yahoo.com" in ask and "account" in ask.lower()
    assert "uid 7" in await ReadEmailTool(user_id=1).run({"account": "me@gmail.com"})
    no_match = await ReadEmailTool(user_id=1).run({"account": "nope@x.id"})
    assert "No connected email account matches" in no_match

    assert "Error" in await ComposeEmailTool().run({"to": "a@b.c"})
    assert "review and send" in await ComposeEmailTool().run({"to": "a@b.c", "subject": "s", "body": "b"})


def test_email_send_route_validates(monkeypatch):
    from conftest import login_headers
    from xone_agent.server import app

    client = TestClient(app, headers=login_headers(1))
    monkeypatch.setattr(email_client, "get_account", lambda uid, aid: None)
    assert client.post("/email/accounts/missing/send", json={"to": "a@b.c", "subject": "s", "body": "b"}).status_code == 404

    acc = email_client.build_account("gmail", "me@gmail.com", "good")
    acc.account_id = "me-gmail-com"
    monkeypatch.setattr(email_client, "get_account", lambda uid, aid: acc if aid == acc.account_id else None)
    sent = []
    monkeypatch.setattr(email_client, "send_message", lambda *a: sent.append(a))
    assert (
        client.post(f"/email/accounts/{acc.account_id}/send", json={"to": "bukan-email", "subject": "s", "body": "b"}).status_code
        == 400
    )
    assert (
        client.post(f"/email/accounts/{acc.account_id}/send", json={"to": "a@b.c", "subject": "s", "body": "b"}).status_code == 200
    )
    assert sent and sent[0][1] == "a@b.c"


# --- multi-account storage ----------------------------------------------------


def test_email_accounts_connect_additively_and_disconnect_independently(isolated_accounts):
    email_client.upsert_account(1, email_client.build_account("yahoo", "me@yahoo.com", "secret1"))
    email_client.upsert_account(1, email_client.build_account("icloud", "me@icloud.com", "secret2"))
    accounts = email_client.list_accounts(1)
    assert sorted(a.address for a in accounts) == ["me@icloud.com", "me@yahoo.com"]
    assert len({a.account_id for a in accounts}) == 2

    # user 2 never sees user 1's accounts
    assert email_client.list_accounts(2) == []

    target = next(a for a in accounts if a.address == "me@yahoo.com")
    assert email_client.delete_account(1, target.account_id)
    remaining = email_client.list_accounts(1)
    assert len(remaining) == 1 and remaining[0].address == "me@icloud.com"


def test_email_reconnect_same_address_updates_in_place(isolated_accounts):
    first = email_client.upsert_account(1, email_client.build_account("yahoo", "me@yahoo.com", "old-pw"))
    second = email_client.upsert_account(1, email_client.build_account("yahoo", "ME@YAHOO.COM", "new-pw"))
    assert first.account_id == second.account_id
    accounts = email_client.list_accounts(1)
    assert len(accounts) == 1 and accounts[0].password == "new-pw"


def test_cross_provider_duplicate_is_rejected(isolated_accounts):
    google_oauth.upsert_account(
        1,
        {"email": "me@gmail.com", "access_token": "at", "refresh_token": "rt", "expires_at": 9999999999, "scopes": ["gmail.readonly"]},
    )
    with pytest.raises(ValueError):
        email_client.upsert_account(
            1, email_client.build_account("custom", "me@gmail.com", "pw", imap_host="h", imap_port=993, smtp_host="h", smtp_port=465)
        )


def test_drive_tool_gating_is_independent_of_imap_only_accounts(isolated_accounts):
    from xone_agent import server

    email_client.upsert_account(1, email_client.build_account("yahoo", "me@yahoo.com", "pw"))
    names = {t.name for t in server._email_and_drive_tools(1)}
    assert "read_email" in names and "gdrive_list_files" not in names

    google_oauth.upsert_account(
        1,
        {"email": "me@gmail.com", "access_token": "at", "refresh_token": "rt", "expires_at": 9999999999, "scopes": ["gmail.readonly"]},
    )
    names = {t.name for t in server._email_and_drive_tools(1)}
    assert "gdrive_list_files" in names and "gdrive_read_file" in names


@pytest.mark.asyncio
async def test_gdrive_tool_asks_when_ambiguous(isolated_accounts):
    from xone_agent.tools.google_tools import GdriveListFilesTool

    google_oauth.upsert_account(
        1, {"email": "a@gmail.com", "access_token": "at", "refresh_token": "rt", "expires_at": 9999999999, "scopes": ["drive.readonly"]}
    )
    google_oauth.upsert_account(
        1, {"email": "b@gmail.com", "access_token": "at2", "refresh_token": "rt2", "expires_at": 9999999999, "scopes": ["drive.readonly"]}
    )
    out = await GdriveListFilesTool(user_id=1).run({})
    assert "a@gmail.com" in out and "b@gmail.com" in out and "account" in out.lower()


def test_legacy_imap_migration(isolated_accounts):
    from xone_agent.config import get_api_key, set_api_key

    set_api_key(
        "email_account_u1",
        json.dumps(
            {
                "address": "old@yahoo.com",
                "password": "oldpw",
                "imap_host": "imap.mail.yahoo.com",
                "imap_port": 993,
                "smtp_host": "smtp.mail.yahoo.com",
                "smtp_port": 465,
                "provider": "yahoo",
            }
        ),
    )
    accounts = email_client.list_accounts(1)
    assert len(accounts) == 1 and accounts[0].address == "old@yahoo.com" and accounts[0].password == "oldpw"
    assert get_api_key("email_account_u1") is None
    # idempotent: a second read doesn't duplicate the migrated account
    assert len(email_client.list_accounts(1)) == 1


def test_legacy_google_migration(isolated_accounts):
    from xone_agent.config import get_api_key, set_api_key

    set_api_key(
        "google_oauth_tokens_u1",
        json.dumps(
            {"access_token": "at", "refresh_token": "rt", "expires_at": 9999999999, "email": "old@gmail.com", "scopes": ["gmail.readonly"]}
        ),
    )
    accounts = google_oauth.list_accounts(1)
    assert len(accounts) == 1 and accounts[0].email == "old@gmail.com"
    assert get_api_key("google_oauth_tokens_u1") is None


def test_legacy_sentinel_discarded_without_duplicate(isolated_accounts):
    from xone_agent.config import get_api_key, set_api_key

    set_api_key(
        "email_account_u1",
        json.dumps(
            {
                "address": "me@gmail.com",
                "password": "",
                "imap_host": "gmail_oauth",
                "imap_port": 0,
                "smtp_host": "gmail_oauth",
                "smtp_port": 0,
                "provider": "gmail_oauth",
            }
        ),
    )
    set_api_key(
        "google_oauth_tokens_u1",
        json.dumps(
            {"access_token": "at", "refresh_token": "rt", "expires_at": 9999999999, "email": "me@gmail.com", "scopes": ["gmail.readonly"]}
        ),
    )
    accounts = email_client.list_accounts(1)
    assert len(accounts) == 1 and accounts[0].address == "me@gmail.com" and accounts[0].provider == "gmail_oauth"
    assert get_api_key("email_account_u1") is None
    assert get_api_key("google_oauth_tokens_u1") is None


# --- speech / OCR routes ---------------------------------------------------------


def test_transcribe_and_ocr_routes(monkeypatch, tmp_path):
    monkeypatch.setenv("XONE_DATA_DIR", str(tmp_path))
    from xone_agent import ocr, speech
    from xone_agent.server import app

    seen = {}

    def fake_transcribe(path, language=None, fast=False):
        seen["fast"] = fast
        seen["suffix"] = path.suffix
        seen["bytes"] = path.read_bytes()
        return {"text": "ingatkan saya bayar listrik", "language": "id", "duration": 2.0}

    monkeypatch.setattr(speech, "transcribe_file", fake_transcribe)
    monkeypatch.setattr(ocr, "image_to_text", lambda image: "TEKS")
    client = TestClient(app)
    assert client.get("/transcribe/status").json()["downloaded"] is False
    res = client.post("/transcribe", content=b"audio-bytes", headers={"Content-Type": "audio/webm;codecs=opus"})
    assert res.json()["text"] == "ingatkan saya bayar listrik" and seen == {"fast": False, "suffix": ".webm", "bytes": b"audio-bytes"}
    client.post("/transcribe?fast=true", content=b"a", headers={"Content-Type": "audio/webm"})
    assert seen["fast"] is True
    assert client.post("/transcribe", content=b"").status_code == 400
    assert client.post("/ocr", content=b"img").json() == {"text": "TEKS"}


def test_tts_routes_pick_a_voice_and_return_wav(monkeypatch, tmp_path):
    monkeypatch.setenv("XONE_DATA_DIR", str(tmp_path))
    from xone_agent import tts
    from xone_agent.server import app

    spoken = []

    def fake_synthesize(text, language=None):
        if not text.strip():
            raise ValueError("Nothing to say.")
        spoken.append((text, language))
        return b"RIFF-fake-wav"

    monkeypatch.setattr(tts, "synthesize", fake_synthesize)
    client = TestClient(app)
    status = client.get("/tts/status", params={"language": "en"}).json()
    assert status == {"language": "en", "voice": "en_US-lessac-medium", "downloaded": False}
    # Languages without a voice fall back to Indonesian.
    assert client.get("/tts/status", params={"language": "ja"}).json()["language"] == "id"
    res = client.post("/tts", json={"text": "Halo", "language": "id"})
    assert res.status_code == 200 and res.headers["content-type"] == "audio/wav" and res.content == b"RIFF-fake-wav"
    assert spoken == [("Halo", "id")]
    assert client.post("/tts", json={"text": "   "}).status_code == 400


def test_voice_flag_adds_the_spoken_reply_style(monkeypatch):
    from conftest import login_headers
    from xone_agent import server
    from xone_agent.agent import VOICE_MODE_PROMPT

    systems = []

    class FakeAgent:
        def __init__(self, provider, tools, system=None):
            systems.append(system)

        async def run(self, history, message):
            if False:
                yield None

    monkeypatch.setattr(server, "Agent", FakeAgent)
    monkeypatch.setattr(server, "create_provider", lambda name, model=None: object())
    client = TestClient(server.app, headers=login_headers(1))
    client.post("/chat", json={"message": "halo", "voice": True}).read()
    client.post("/chat", json={"message": "halo"}).read()
    assert systems[0] is not None and VOICE_MODE_PROMPT in systems[0]
    assert systems[1] is None
