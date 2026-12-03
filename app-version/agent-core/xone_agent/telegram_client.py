"""XMANDE's Telegram integration, via Telethon.

Uses Telegram's own published client API (an `api_id`/`api_hash` pair from
my.telegram.org) over MTProto — the same sanctioned access third-party
Telegram clients are built on, not a scrape of Telegram Web. Logging in
produces a session string that is equivalent to being logged into the
user's real Telegram account, so it's stored in the OS keyring exactly
like an LLM provider API key (see config.py) — never written to a plain
file, never sent anywhere but Telegram's own servers.

Calls/voice-video are explicitly out of scope: Telethon only exposes call
*signaling*, and the actual media engine (tgcalls) is a separate, much
heavier native integration — deferred.
"""

from __future__ import annotations

from typing import Any

from telethon import TelegramClient
from telethon.sessions import StringSession
from telethon.tl.functions.contacts import GetContactsRequest

from .config import clear_api_key, get_api_key, set_api_key
from ._bundled_defaults import get_default as _get_bundled_default
from .paths import read_dotenv_value, user_scope

_API_ID_KEY = "telegram_api_id"
_API_HASH_KEY = "telegram_api_hash"
_SESSION_KEY = "telegram_session"


def _get_app_credentials() -> tuple[str | None, str | None]:
    """App-level Telegram API id/hash (owned by the XMANDE app/developer, not per end-user)."""
    api_id = (
        read_dotenv_value("XONE_TELEGRAM_API_ID", "TELEGRAM_API_ID")
        or get_api_key(_API_ID_KEY)
        or _get_bundled_default("XONE_TELEGRAM_API_ID")
        or _get_bundled_default("TELEGRAM_API_ID")
        or None
    )
    api_hash = (
        read_dotenv_value("XONE_TELEGRAM_API_HASH", "TELEGRAM_API_HASH")
        or get_api_key(_API_HASH_KEY)
        or _get_bundled_default("XONE_TELEGRAM_API_HASH")
        or _get_bundled_default("TELEGRAM_API_HASH")
        or None
    )
    return api_id, api_hash


def _session_key(user_id: int | None) -> str:
    return f"{_SESSION_KEY}_{user_scope(user_id)}"


class TelegramNotConfigured(RuntimeError):
    """No api_id/api_hash saved yet (XMANDE Settings)."""


class TelegramNotLoggedIn(RuntimeError):
    """Credentials exist but there's no logged-in session yet."""


def has_credentials() -> bool:
    api_id, api_hash = _get_app_credentials()
    return bool(api_id and api_hash)


def save_credentials(api_id: str, api_hash: str) -> None:
    set_api_key(_API_ID_KEY, api_id.strip())
    set_api_key(_API_HASH_KEY, api_hash.strip())


def is_logged_in(user_id: int | None = None) -> bool:
    return bool(get_api_key(_session_key(user_id)))


def logout(user_id: int | None = None) -> None:
    clear_api_key(_session_key(user_id))


def _credentials() -> tuple[int, str]:
    api_id, api_hash = _get_app_credentials()
    if not api_id or not api_hash:
        raise TelegramNotConfigured(
            "Telegram is not configured in this XMANDE build (set XONE_TELEGRAM_API_ID & XONE_TELEGRAM_API_HASH)."
        )
    return int(api_id), api_hash


def new_client(session_str: str = "") -> TelegramClient:
    """A client for a given (possibly empty/intermediate) session string."""
    api_id, api_hash = _credentials()
    return TelegramClient(StringSession(session_str), api_id, api_hash)


def save_session(session_str: str, user_id: int | None = None) -> None:
    set_api_key(_session_key(user_id), session_str)


def logged_in_client(user_id: int | None = None) -> TelegramClient:
    """A client for the saved, fully logged-in session (use as `async with`)."""
    session_str = get_api_key(_session_key(user_id))
    if not session_str:
        raise TelegramNotLoggedIn("Not logged in to Telegram yet. Log in from the Telegram app first.")
    return new_client(session_str)


# --- Shared operations, used by both the REST routes and the agent tool.
# Each call opens its own short-lived connection (agent-core has no long-running
# Telegram session of its own), so dialog entities must be re-warmed via
# get_dialogs() before referencing one by id within the same connection.

_DEFAULT_DIALOG_LIMIT = 50
_DEFAULT_MESSAGE_LIMIT = 40


async def list_dialogs(limit: int = _DEFAULT_DIALOG_LIMIT, user_id: int | None = None) -> list[dict[str, Any]]:
    async with logged_in_client(user_id=user_id) as client:
        dialogs = await client.get_dialogs(limit=limit)
        out = []
        for d in dialogs:
            kind = "channel" if d.is_channel else "group" if d.is_group else "user"
            last = d.message
            out.append(
                {
                    "id": d.id,
                    "name": d.name or str(d.id),
                    "kind": kind,
                    "unread_count": d.unread_count,
                    "last_message": last.message if last else None,
                    "last_date": last.date.isoformat() if last and last.date else None,
                }
            )
        return out


async def fetch_messages(
    dialog_id: int, limit: int = _DEFAULT_MESSAGE_LIMIT, user_id: int | None = None
) -> list[dict[str, Any]]:
    async with logged_in_client(user_id=user_id) as client:
        await client.get_dialogs(limit=_DEFAULT_DIALOG_LIMIT)  # warm this connection's entity cache
        messages = await client.get_messages(dialog_id, limit=limit)
        out = []
        for m in reversed(list(messages)):
            if m is None:
                continue
            out.append(
                {
                    "id": m.id,
                    "text": m.message or "",
                    "out": bool(m.out),
                    "date": m.date.isoformat() if m.date else None,
                    "sender_id": m.sender_id,
                }
            )
        return out


async def find_dialog(query: str, user_id: int | None = None) -> list[dict[str, Any]]:
    """Dialogs whose name contains `query` (case-insensitive)."""
    q = query.strip().lower()
    dialogs = await list_dialogs(limit=100, user_id=user_id)
    return [d for d in dialogs if q in d["name"].lower()]


async def send_text(dialog_id: int, text: str, user_id: int | None = None) -> None:
    async with logged_in_client(user_id=user_id) as client:
        await client.get_dialogs(limit=_DEFAULT_DIALOG_LIMIT)  # warm this connection's entity cache
        await client.send_message(dialog_id, text)


async def send_to_self(text: str, user_id: int | None = None) -> None:
    """A message to the user's own Saved Messages (scheduled-task reports)."""
    async with logged_in_client(user_id=user_id) as client:
        await client.send_message("me", text)


async def list_contacts(user_id: int | None = None) -> list[dict[str, Any]]:
    """The user's real Telegram address book (name + phone), for the Contacts
    "Import from Telegram" action. Only entries with a phone number are
    returned — Telegram only exposes one when the contact shared it or it was
    added by phone number, and a phone number is what XMANDE's own Contacts are
    matched by."""
    async with logged_in_client(user_id=user_id) as client:
        result = await client(GetContactsRequest(hash=0))
        out = []
        for u in result.users:
            phone = getattr(u, "phone", None)
            if not phone:
                continue
            name = " ".join(p for p in (u.first_name, u.last_name) if p) or (u.username or str(u.id))
            out.append({"name": name, "phone": phone})
        return out


async def fetch_my_profile(user_id: int | None = None) -> dict[str, str]:
    """Fetch the signed-in Telegram user's name, phone, username, and bio."""
    async with logged_in_client(user_id=user_id) as client:
        me = await client.get_me()
        first = getattr(me, "first_name", None) or ""
        last = getattr(me, "last_name", None) or ""
        display_name = " ".join(p for p in (first, last) if p).strip()
        raw_phone = str(getattr(me, "phone", None) or "").strip()
        phone = f"+{raw_phone}" if raw_phone and not raw_phone.startswith("+") else raw_phone
        username = str(getattr(me, "username", None) or "").strip()
        bio = ""
        try:
            from telethon.tl.functions.users import GetFullUserRequest

            full = await client(GetFullUserRequest("me"))
            bio = str(getattr(getattr(full, "full_user", None), "about", None) or "").strip()
        except Exception:  # noqa: BLE001
            pass
        return {
            "display_name": display_name,
            "phone_number": phone,
            "username": f"@{username}" if username else "",
            "bio": bio,
        }
