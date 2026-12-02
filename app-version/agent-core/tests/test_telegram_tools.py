from __future__ import annotations

import pytest

from xone_agent import telegram_client
from xone_agent.tools.telegram_tools import ComposeTelegramMessageTool, ReadTelegramTool

_DIALOGS = [
    {"id": 100, "name": "Kadis Kesehatan", "kind": "user", "unread_count": 2, "last_message": "Oke siap", "last_date": "2026-01-01T10:00:00"},
    {"id": 200, "name": "Keluarga Besar", "kind": "group", "unread_count": 0, "last_message": "Ya nanti ya", "last_date": "2026-01-01T09:00:00"},
    {"id": 300, "name": "Kadis Pendidikan", "kind": "user", "unread_count": 0, "last_message": None, "last_date": None},
]

_MESSAGES = [
    {"id": 1, "text": "Halo, soal kerjasama ya?", "out": False, "date": "2026-01-01T09:55:00", "sender_id": 100},
    {"id": 2, "text": "Betul, kami ingin ajukan proposal.", "out": True, "date": "2026-01-01T10:00:00", "sender_id": None},
]


_seen_user_ids: list[int | None] = []


async def _fake_list_dialogs(limit: int = 50, user_id: int | None = None):
    _seen_user_ids.append(user_id)
    return _DIALOGS


async def _fake_find_dialog(query: str, user_id: int | None = None):
    _seen_user_ids.append(user_id)
    q = query.strip().lower()
    return [d for d in _DIALOGS if q in d["name"].lower()]


async def _fake_fetch_messages(dialog_id: int, limit: int = 40, user_id: int | None = None):
    _seen_user_ids.append(user_id)
    return _MESSAGES


@pytest.mark.asyncio
async def test_read_telegram_uses_the_requesting_users_session():
    _seen_user_ids.clear()
    await ReadTelegramTool(user_id=8).run({})
    await ReadTelegramTool(user_id=8).run({"chat": "Keluarga Besar"})
    assert _seen_user_ids and all(uid == 8 for uid in _seen_user_ids)


@pytest.fixture(autouse=True)
def _patch_telegram_client(monkeypatch):
    monkeypatch.setattr(telegram_client, "list_dialogs", _fake_list_dialogs)
    monkeypatch.setattr(telegram_client, "find_dialog", _fake_find_dialog)
    monkeypatch.setattr(telegram_client, "fetch_messages", _fake_fetch_messages)


@pytest.mark.asyncio
async def test_read_telegram_lists_dialogs_when_no_chat_given():
    result = await ReadTelegramTool().run({})
    assert "Kadis Kesehatan" in result
    assert "Keluarga Besar" in result
    assert "2 unread" in result


@pytest.mark.asyncio
async def test_read_telegram_reads_specific_dialog():
    result = await ReadTelegramTool().run({"chat": "Keluarga Besar"})
    assert "Betul, kami ingin ajukan proposal." in result


@pytest.mark.asyncio
async def test_read_telegram_ambiguous_match_asks_instead_of_guessing():
    result = await ReadTelegramTool().run({"chat": "kadis"})
    assert "AMBIGUOUS" in result
    assert "Kadis Kesehatan" in result
    assert "Kadis Pendidikan" in result


@pytest.mark.asyncio
async def test_read_telegram_not_found():
    result = await ReadTelegramTool().run({"chat": "nobody"})
    assert "NOT FOUND" in result


@pytest.mark.asyncio
async def test_read_telegram_not_logged_in(monkeypatch):
    async def _raise(*args, **kwargs):
        raise telegram_client.TelegramNotLoggedIn("not logged in")

    monkeypatch.setattr(telegram_client, "list_dialogs", _raise)
    result = await ReadTelegramTool().run({})
    assert "not logged in" in result.lower()


@pytest.mark.asyncio
async def test_compose_telegram_message_requires_arguments():
    result = await ComposeTelegramMessageTool().run({"to": "Budi"})
    assert "Error" in result


@pytest.mark.asyncio
async def test_compose_telegram_message_draft():
    result = await ComposeTelegramMessageTool().run({"to": "Budi", "content": "Halo"})
    assert "Budi" in result
    assert "review and send" in result


def test_telegram_sessions_are_isolated_per_user_id(monkeypatch):
    store: dict[str, str] = {}
    monkeypatch.setattr(telegram_client, "get_api_key", lambda k: store.get(k))
    monkeypatch.setattr(telegram_client, "set_api_key", lambda k, v: store.__setitem__(k, v))
    monkeypatch.setattr(telegram_client, "clear_api_key", lambda k: store.pop(k, None))

    assert not telegram_client.is_logged_in(user_id=1)
    telegram_client.save_session("sess-user-1", user_id=1)
    assert telegram_client.is_logged_in(user_id=1)
    assert not telegram_client.is_logged_in(user_id=2)
    telegram_client.save_session("sess-user-2", user_id=2)

    telegram_client.logout(user_id=1)
    assert not telegram_client.is_logged_in(user_id=1)
    assert telegram_client.is_logged_in(user_id=2)

    # No shared, user-less session to fall back on.
    with pytest.raises(PermissionError):
        telegram_client.is_logged_in(user_id=None)


@pytest.mark.asyncio
async def test_telegram_qr_start_and_poll(monkeypatch):
    from xone_agent import telegram_routes

    saved: dict[tuple[int | None], str] = {}

    class _FakeSession:
        def save(self):
            return "qr-session-str"

    class _FakeQrLogin:
        url = "tg://login?token=abc123"

        async def wait(self, timeout: int = 120):
            return None

    class _FakeClient:
        session = _FakeSession()

        async def connect(self):
            pass

        async def disconnect(self):
            pass

        async def qr_login(self):
            return _FakeQrLogin()

    monkeypatch.setattr(telegram_client, "has_credentials", lambda: True)
    monkeypatch.setattr(telegram_client, "new_client", lambda s="": _FakeClient())
    monkeypatch.setattr(telegram_client, "save_session", lambda s, user_id=None: saved.__setitem__((user_id,), s))

    started = await telegram_routes.qr_start(user_id=7)
    assert started["url"] == "tg://login?token=abc123"
    assert started["qr_svg_data_url"].startswith("data:image/svg+xml")

    import asyncio

    await asyncio.sleep(0.05)
    polled = await telegram_routes.qr_poll(started["qr_id"])
    assert polled["status"] == "ok"
    assert saved[(7,)] == "qr-session-str"


def test_app_credentials_loaded_from_env(monkeypatch):
    monkeypatch.setenv("XONE_TELEGRAM_API_ID", "123456")
    monkeypatch.setenv("XONE_TELEGRAM_API_HASH", "abcdef123456")
    assert telegram_client.has_credentials()
    assert telegram_client._credentials() == (123456, "abcdef123456")
