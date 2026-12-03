"""XMANDE's WhatsApp integration, via Meta's WhatsApp Business Cloud API.

Each XMANDE user brings their own WhatsApp Business setup entirely (a Phone Number ID, a
long-lived System User access token, and an App Secret for webhook signature verification)
— unlike Telegram's api_id/api_hash, there is no app-level credential XMANDE can bundle here,
since every user sends from their own registered WhatsApp Business number. Credentials live
in a dedicated keyring service (not config.py's shared "xone-agent" service), one blob per
user — the same reasoning email_client.py/google_oauth.py already established this session.

Receiving messages needs a public HTTPS webhook (see whatsapp_routes.py); Meta's calls carry
no XMANDE login token, so a small non-secret routing index (`whatsapp_routing.json`) maps an
inbound phone_number_id/verify_token back to the XMANDE user it belongs to — every other route
in this codebase is called *by* the XMANDE frontend, which already knows its own user, so this
index has no precedent elsewhere and exists solely to answer "whose webhook call is this."

Templates and the 24-hour customer service window: free-form text only works as a reply
within 24h of the contact's last message; outside that window Meta requires a pre-approved
template message (a separate Meta Business Manager workflow, out of scope here) —
`send_text` surfaces that rejection as a friendly `WhatsAppError` instead of a raw API error.
"""

from __future__ import annotations

import hashlib
import hmac
import json
import re
import time
from dataclasses import asdict, dataclass, field
from pathlib import Path
from typing import Any

import httpx
import keyring
import keyring.errors

from . import contact_profiles
from .paths import data_dir, user_scope

_KEYRING_SERVICE = "xone-whatsapp"
_ROUTING_FILE = "whatsapp_routing.json"
_MESSAGE_LOG_LIMIT = 200
_TIMEOUT_S = 25
_GRAPH_API_BASE = "https://graph.facebook.com/v23.0"
_RE_ENGAGEMENT_ERROR_CODE = 131047


class WhatsAppNotConfigured(RuntimeError):
    """No WhatsApp Business credentials saved yet for this user."""


class WhatsAppError(RuntimeError):
    """A send/API call failed — message is meant to be shown to the user as-is."""


@dataclass
class WhatsAppConfig:
    phone_number_id: str
    access_token: str
    app_secret: str
    verify_token: str
    display_phone_number: str = ""


@dataclass
class WhatsAppMessage:
    id: str
    from_number: str
    text: str
    received_at: float = field(default_factory=time.time)


def _digits(raw: str) -> str:
    return re.sub(r"\D", "", raw or "")


def _same_number(a: str, b: str, tail: int = 9) -> bool:
    """Loose match tolerating +/country-code/leading-0 differences between how a contact's
    number was typed and how Meta reports the sender's number (digits only, no +)."""
    da, db = _digits(a), _digits(b)
    if not da or not db:
        return False
    return da[-tail:] == db[-tail:]


# --- Per-user credential storage (keyring) ----------------------------------


def _secret_name(user_id: int) -> str:
    return f"u{user_id}"


def _set_secret(user_id: int, config: WhatsAppConfig) -> None:
    keyring.set_password(_KEYRING_SERVICE, _secret_name(user_id), json.dumps(asdict(config)))


def _get_secret(user_id: int) -> WhatsAppConfig | None:
    try:
        raw = keyring.get_password(_KEYRING_SERVICE, _secret_name(user_id))
    except keyring.errors.KeyringError:
        return None
    if not raw:
        return None
    try:
        data = json.loads(raw)
        return WhatsAppConfig(
            phone_number_id=str(data.get("phone_number_id") or ""),
            access_token=str(data.get("access_token") or ""),
            app_secret=str(data.get("app_secret") or ""),
            verify_token=str(data.get("verify_token") or ""),
            display_phone_number=str(data.get("display_phone_number") or ""),
        )
    except (ValueError, TypeError):
        return None


def _delete_secret(user_id: int) -> None:
    try:
        keyring.delete_password(_KEYRING_SERVICE, _secret_name(user_id))
    except keyring.errors.KeyringError:
        pass


# --- Non-secret routing index (phone_number_id/verify_token -> user_id) -----


def _routing_path() -> Path:
    return data_dir() / _ROUTING_FILE


def _load_routing() -> list[dict[str, Any]]:
    path = _routing_path()
    if not path.exists():
        return []
    try:
        data = json.loads(path.read_text(encoding="utf-8"))
    except (OSError, ValueError):
        return []
    return data if isinstance(data, list) else []


def _save_routing(items: list[dict[str, Any]]) -> None:
    _routing_path().write_text(json.dumps(items, indent=2), encoding="utf-8")


def _update_routing(user_id: int, phone_number_id: str, verify_token: str) -> None:
    items = [i for i in _load_routing() if i.get("user_id") != user_id]
    items.append({"user_id": user_id, "phone_number_id": phone_number_id, "verify_token": verify_token})
    _save_routing(items)


def _remove_routing(user_id: int) -> None:
    _save_routing([i for i in _load_routing() if i.get("user_id") != user_id])


def route_for_phone_number_id(phone_number_id: str) -> int | None:
    for item in _load_routing():
        if item.get("phone_number_id") == phone_number_id:
            uid = item.get("user_id")
            return int(uid) if uid is not None else None
    return None


def route_for_verify_token(token: str) -> bool:
    return any(item.get("verify_token") == token for item in _load_routing())


# --- Credential CRUD ---------------------------------------------------------


def has_credentials(user_id: int | None) -> bool:
    return _get_secret(int(user_id)) is not None  # type: ignore[arg-type]


def get_config(user_id: int | None) -> WhatsAppConfig | None:
    """Public accessor for routes that need the app secret (webhook signature check)."""
    return _get_secret(int(user_id))  # type: ignore[arg-type]


def status(user_id: int | None) -> dict[str, Any]:
    cfg = _get_secret(int(user_id))  # type: ignore[arg-type]
    return {"configured": cfg is not None, "display_phone_number": cfg.display_phone_number if cfg else ""}


def save_credentials(
    user_id: int | None,
    phone_number_id: str,
    access_token: str,
    app_secret: str,
    verify_token: str,
    display_phone_number: str = "",
) -> None:
    uid = int(user_id)  # type: ignore[arg-type]
    config = WhatsAppConfig(
        phone_number_id=phone_number_id.strip(),
        access_token=access_token.strip(),
        app_secret=app_secret.strip(),
        verify_token=verify_token.strip(),
        display_phone_number=display_phone_number.strip(),
    )
    _set_secret(uid, config)
    _update_routing(uid, config.phone_number_id, config.verify_token)


def clear_credentials(user_id: int | None) -> None:
    uid = int(user_id)  # type: ignore[arg-type]
    _delete_secret(uid)
    _remove_routing(uid)


def _config_or_raise(user_id: int | None) -> WhatsAppConfig:
    cfg = _get_secret(int(user_id))  # type: ignore[arg-type]
    if cfg is None:
        raise WhatsAppNotConfigured("WhatsApp isn't set up yet. Add your WhatsApp Business credentials first.")
    return cfg


# --- Contact resolution (via Contact Profiles' new `whatsapp` field) --------


def resolve_contact(user_id: int | None, name_or_number: str) -> tuple[str | None, list[str]]:
    """Resolve a contact name to a WhatsApp number via Contact Profiles. Returns
    (number, candidate_names): number is None, with the matching names listed, when zero or
    more than one profile matches — the caller asks instead of guessing, same rule
    telegram_client.find_dialog's callers already follow. A string that already looks like a
    phone number is returned as-is, no profile lookup needed."""
    raw = name_or_number.strip()
    if not raw:
        return None, []
    if len(_digits(raw)) >= 8 and len(raw) - len(_digits(raw)) <= 1:  # only a leading '+' allowed
        return raw, []
    profiles = [p for p in contact_profiles.list_profiles(user_id, query=raw) if p.whatsapp]
    if len(profiles) == 1:
        return profiles[0].whatsapp, []
    return None, [p.display_name for p in profiles]


# --- Sending ------------------------------------------------------------


async def send_text(user_id: int | None, to: str, body: str) -> None:
    cfg = _config_or_raise(user_id)
    number, candidates = resolve_contact(user_id, to)
    if number is None:
        if candidates:
            raise WhatsAppError(
                f"'{to}' matches more than one contact with a WhatsApp number: {', '.join(candidates)}. "
                "Ask which one, or send to the number directly."
            )
        raise WhatsAppError(
            f"No contact with a WhatsApp number matches '{to}'. Add one in Contacts first, or send to a "
            "number directly (with country code, e.g. +6281234567890)."
        )
    payload = {"messaging_product": "whatsapp", "to": number, "type": "text", "text": {"body": body}}
    headers = {"Authorization": f"Bearer {cfg.access_token}", "Content-Type": "application/json"}
    async with httpx.AsyncClient(timeout=_TIMEOUT_S) as http:
        res = await http.post(f"{_GRAPH_API_BASE}/{cfg.phone_number_id}/messages", headers=headers, json=payload)
    if res.status_code >= 400:
        data: dict[str, Any] = {}
        try:
            data = res.json()
        except ValueError:
            pass
        error = data.get("error") or {}
        if error.get("code") == _RE_ENGAGEMENT_ERROR_CODE:
            raise WhatsAppError(
                "WhatsApp rejected this message: it's been more than 24 hours since this contact last "
                "messaged you, so only a pre-approved template message can restart the conversation "
                "(set one up in Meta Business Manager)."
            )
        raise WhatsAppError(f"WhatsApp send failed ({res.status_code}): {error.get('message') or res.text}")


# --- Webhook signature verification -----------------------------------------


def verify_signature(app_secret: str, raw_body: bytes, header_value: str | None) -> bool:
    if not header_value or not header_value.startswith("sha256="):
        return False
    expected = hmac.new(app_secret.encode(), raw_body, hashlib.sha256).hexdigest()
    return hmac.compare_digest(expected, header_value.removeprefix("sha256="))


# --- Inbound message log (per user, deduped by Meta's own message id) ------


def _messages_path(user_id: int) -> Path:
    return data_dir() / f"whatsapp_messages_{user_scope(user_id)}.json"


def _load_messages(user_id: int) -> list[dict[str, Any]]:
    path = _messages_path(user_id)
    if not path.exists():
        return []
    try:
        data = json.loads(path.read_text(encoding="utf-8"))
    except (OSError, ValueError):
        return []
    return data if isinstance(data, list) else []


def record_inbound_message(user_id: int, message_id: str, from_number: str, text: str) -> None:
    items = _load_messages(user_id)
    if any(m.get("id") == message_id for m in items):
        return  # Meta retries webhook delivery for up to 7 days — dedup by message id
    items.append({"id": message_id, "from": from_number, "text": text, "received_at": time.time()})
    items = items[-_MESSAGE_LOG_LIMIT:]
    _messages_path(user_id).write_text(json.dumps(items, indent=2), encoding="utf-8")


def list_messages(user_id: int | None, limit: int = 30, contact: str | None = None) -> list[dict[str, Any]]:
    uid = int(user_id)  # type: ignore[arg-type]
    items = list(reversed(_load_messages(uid)))
    if contact:
        number, _candidates = resolve_contact(uid, contact)
        if number:
            items = [m for m in items if _same_number(str(m.get("from") or ""), number)]
    return items[:limit]
