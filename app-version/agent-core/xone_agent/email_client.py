"""Real email (IMAP to read, SMTP to send) for the Email app and the Assistant.

A XMANDE user can connect more than one account at once (e.g. a personal Gmail +
a work Gmail + a Yahoo account). Non-secret account metadata lives in a JSON
index file per user (`email_accounts_<uID>.json`, under XONE_DATA_DIR — same
shape as mcp_store.py's server list); each account's password lives separately
in the OS keyring, keyed by its own `account_id` — never written to that JSON
file. Outlook.com isn't offered: Microsoft turned off password logins for
IMAP/SMTP there (OAuth only).

Google accounts (provider "gmail_oauth") are NOT stored here — they live in
google_oauth.py's own multi-account store, keyed by the same kind of
account_id. `list_accounts` merges both into one view for the Email app and
the Assistant's tools, so callers rarely need to care which store an account
actually lives in.

All functions are blocking; call them through asyncio.to_thread.
"""

from __future__ import annotations

import email
import imaplib
import json
import re
import smtplib
import time
from dataclasses import dataclass
from email.message import EmailMessage
from email.policy import default as default_policy
from email.utils import parseaddr
from pathlib import Path
from typing import Any

import keyring
import keyring.errors

from .paths import data_dir, slugify, user_scope
from .text_utils import html_to_text

PRESETS: dict[str, dict[str, Any]] = {
    "gmail": {"imap_host": "imap.gmail.com", "imap_port": 993, "smtp_host": "smtp.gmail.com", "smtp_port": 465},
    "yahoo": {"imap_host": "imap.mail.yahoo.com", "imap_port": 993, "smtp_host": "smtp.mail.yahoo.com", "smtp_port": 465},
    "icloud": {"imap_host": "imap.mail.me.com", "imap_port": 993, "smtp_host": "smtp.mail.me.com", "smtp_port": 587},
}
_TIMEOUT_S = 25
_KEYRING_SERVICE = "xone-email-accounts"


class EmailNotConfigured(RuntimeError):
    pass


class EmailAuthError(RuntimeError):
    pass


@dataclass
class EmailAccount:
    address: str
    password: str
    imap_host: str
    imap_port: int
    smtp_host: str
    smtp_port: int
    provider: str = "custom"
    user_id: int | None = None
    account_id: str = ""
    connected_at: float = 0.0


def _account_id_for(address: str) -> str:
    return slugify(address.strip().lower(), fallback="account")


def _store_path(user_id: int | None) -> Path:
    return data_dir() / f"email_accounts_{user_scope(user_id)}.json"


def _secret_name(user_id: int, account_id: str) -> str:
    return f"u{user_id}:{account_id}:password"


def _set_secret(user_id: int, account_id: str, password: str) -> None:
    keyring.set_password(_KEYRING_SERVICE, _secret_name(user_id, account_id), password)


def _get_secret(user_id: int, account_id: str) -> str:
    try:
        return keyring.get_password(_KEYRING_SERVICE, _secret_name(user_id, account_id)) or ""
    except keyring.errors.KeyringError:
        return ""


def _delete_secret(user_id: int, account_id: str) -> None:
    try:
        keyring.delete_password(_KEYRING_SERVICE, _secret_name(user_id, account_id))
    except keyring.errors.KeyringError:
        pass


def _to_index_dict(account: EmailAccount) -> dict[str, Any]:
    """Serialize for the on-disk JSON index — never the password."""
    return {
        "account_id": account.account_id,
        "address": account.address,
        "imap_host": account.imap_host,
        "imap_port": account.imap_port,
        "smtp_host": account.smtp_host,
        "smtp_port": account.smtp_port,
        "provider": account.provider,
        "connected_at": account.connected_at,
    }


def _from_index_dict(raw: dict[str, Any], user_id: int) -> EmailAccount:
    account_id = str(raw.get("account_id") or _account_id_for(str(raw.get("address") or "")))
    return EmailAccount(
        address=str(raw.get("address") or ""),
        password=_get_secret(user_id, account_id),
        imap_host=str(raw.get("imap_host") or ""),
        imap_port=int(raw.get("imap_port") or 0),
        smtp_host=str(raw.get("smtp_host") or ""),
        smtp_port=int(raw.get("smtp_port") or 0),
        provider=str(raw.get("provider") or "custom"),
        user_id=user_id,
        account_id=account_id,
        connected_at=float(raw.get("connected_at") or 0.0),
    )


def _migrate_legacy(user_id: int) -> None:
    """Fold the old single-slot `email_account_<uID>` keyring entry (pre-multi-account) into
    the new per-account store, then clear it — a one-time, idempotent upgrade step."""
    from .config import clear_api_key, get_api_key

    legacy_key = f"email_account_{user_scope(user_id)}"
    raw = get_api_key(legacy_key)
    if not raw:
        return
    # Clear first: upsert_account below calls list_imap_accounts -> _load_raw -> this
    # function again, and without the key already gone that recurses forever.
    clear_api_key(legacy_key)
    try:
        data = json.loads(raw)
    except (ValueError, TypeError):
        return
    if str(data.get("provider")) == "gmail_oauth":
        # The real data lives under the old google_oauth single-slot key, migrated
        # separately by google_oauth._migrate_legacy — discard this sentinel so it
        # doesn't become a phantom duplicate with no real password behind it.
        return
    try:
        account = EmailAccount(
            address=str(data.get("address") or ""),
            password=str(data.get("password") or ""),
            imap_host=str(data.get("imap_host") or ""),
            imap_port=int(data.get("imap_port") or 0),
            smtp_host=str(data.get("smtp_host") or ""),
            smtp_port=int(data.get("smtp_port") or 0),
            provider=str(data.get("provider") or "custom"),
            user_id=user_id,
        )
    except (ValueError, TypeError):
        return
    if account.address:
        upsert_account(user_id, account)


def _load_raw(user_id: int | None) -> list[EmailAccount]:
    path = _store_path(user_id)  # raises if user_id is None, before we rely on it being an int below
    uid = int(user_id)  # type: ignore[arg-type]
    _migrate_legacy(uid)
    if not path.exists():
        return []
    try:
        data = json.loads(path.read_text(encoding="utf-8"))
    except (OSError, ValueError):
        return []
    if not isinstance(data, list):
        return []
    return [_from_index_dict(item, uid) for item in data if isinstance(item, dict)]


def _save_raw(user_id: int | None, items: list[EmailAccount]) -> None:
    path = _store_path(user_id)
    path.write_text(json.dumps([_to_index_dict(a) for a in items], indent=2), encoding="utf-8")


def list_imap_accounts(user_id: int | None) -> list[EmailAccount]:
    """IMAP/custom accounts only — this store, not Google's."""
    return _load_raw(user_id)


def list_accounts(user_id: int | None) -> list[EmailAccount]:
    """Every connected email-capable account for this user, IMAP and Google alike."""
    from . import google_oauth

    imap_accounts = list_imap_accounts(user_id)
    google_accounts = [
        EmailAccount(
            address=g.email,
            password="",
            imap_host="gmail_oauth",
            imap_port=0,
            smtp_host="gmail_oauth",
            smtp_port=0,
            provider="gmail_oauth",
            user_id=user_id,
            account_id=g.account_id,
            connected_at=g.connected_at,
        )
        for g in google_oauth.list_accounts(user_id)
    ]
    return sorted(imap_accounts + google_accounts, key=lambda a: a.connected_at)


def get_account(user_id: int | None, account_id: str) -> EmailAccount | None:
    for account in list_accounts(user_id):
        if account.account_id == account_id:
            return account
    return None


def resolve_account(user_id: int | None, hint: str | None) -> tuple[EmailAccount | None, list[EmailAccount]]:
    """Pick the account a tool call means. Exactly one connected account is used regardless
    of `hint` (nothing to disambiguate); otherwise `hint` (an address or account_id) must
    match one, case-insensitively, or `None` is returned alongside the candidate list so the
    caller can ask which account to use instead of guessing."""
    accounts = list_accounts(user_id)
    if len(accounts) == 1:
        return accounts[0], accounts
    if not hint:
        return None, accounts
    needle = hint.strip().lower()
    for account in accounts:
        if account.address.lower() == needle or account.account_id == needle:
            return account, accounts
    return None, accounts


def upsert_account(user_id: int | None, account: EmailAccount) -> EmailAccount:
    items = list_imap_accounts(user_id)  # raises if user_id is None, before we rely on it below
    uid = int(user_id)  # type: ignore[arg-type]
    account_id = _account_id_for(account.address)

    from . import google_oauth

    already_imap = any(i.account_id == account_id for i in items)
    if not already_imap and any(g.account_id == account_id for g in google_oauth.list_accounts(uid)):
        raise ValueError(
            f"{account.address} is already connected via Google sign-in. Disconnect it there first, "
            "or just reconnect through Google to update it."
        )

    account.user_id = uid
    account.account_id = account_id
    existing = next((i for i in items if i.account_id == account_id), None)
    account.connected_at = existing.connected_at if existing else time.time()
    _set_secret(uid, account_id, account.password)
    if existing:
        items = [account if i.account_id == account_id else i for i in items]
    else:
        items.append(account)
    _save_raw(uid, items)
    return account


def delete_account(user_id: int | None, account_id: str) -> bool:
    items = list_imap_accounts(user_id)  # raises if user_id is None, before we rely on it below
    uid = int(user_id)  # type: ignore[arg-type]
    remaining = [i for i in items if i.account_id != account_id]
    if len(remaining) == len(items):
        return False
    _delete_secret(uid, account_id)
    _save_raw(uid, remaining)
    return True


def build_account(provider: str, address: str, password: str, **custom: Any) -> EmailAccount:
    settings = dict(PRESETS.get(provider, {}))
    for k in ("imap_host", "imap_port", "smtp_host", "smtp_port"):
        if custom.get(k):
            settings[k] = custom[k]
    missing = [k for k in ("imap_host", "imap_port", "smtp_host", "smtp_port") if not settings.get(k)]
    if missing:
        raise ValueError(f"Missing server settings: {', '.join(missing)}")
    return EmailAccount(
        address=address.strip(),
        password=re.sub(r"\s+", "", password) if provider == "gmail" else password.strip(),
        imap_host=str(settings["imap_host"]),
        imap_port=int(settings["imap_port"]),
        smtp_host=str(settings["smtp_host"]),
        smtp_port=int(settings["smtp_port"]),
        provider=provider if provider in PRESETS else "custom",
    )


def _imap(account: EmailAccount) -> imaplib.IMAP4_SSL:
    conn = imaplib.IMAP4_SSL(account.imap_host, account.imap_port, timeout=_TIMEOUT_S)
    try:
        conn.login(account.address, account.password)
    except imaplib.IMAP4.error as exc:
        raw_err = exc.args[0].decode(errors="replace") if exc.args and isinstance(exc.args[0], bytes) else str(exc)
        raise EmailAuthError(
            f"Login failed ({raw_err}) — check the address and password. Gmail needs a 16-character App Password "
            "(Google Account → Security → 2-Step Verification → App passwords) with IMAP enabled."
        ) from exc
    return conn


def _smtp(account: EmailAccount) -> smtplib.SMTP:
    if account.smtp_port == 465:
        conn: smtplib.SMTP = smtplib.SMTP_SSL(account.smtp_host, account.smtp_port, timeout=_TIMEOUT_S)
    else:
        conn = smtplib.SMTP(account.smtp_host, account.smtp_port, timeout=_TIMEOUT_S)
        conn.starttls()
    try:
        conn.login(account.address, account.password)
    except smtplib.SMTPAuthenticationError as exc:
        conn.quit()
        raise EmailAuthError("SMTP login failed — check the password (Gmail needs an App Password).") from exc
    return conn


def verify_account(account: EmailAccount) -> None:
    if account.provider == "gmail_oauth":
        from . import google_oauth

        google_oauth.get_valid_access_token(account.user_id, account.account_id)
        return
    _imap(account).logout()
    _smtp(account).quit()


def _quote(value: str) -> str:
    return '"' + value.replace("\\", "\\\\").replace('"', '\\"') + '"'


def _parse_fetch(data: list[Any]) -> list[tuple[str, bytes]]:
    """imaplib FETCH response → [(metadata line, literal bytes)]."""
    return [(item[0].decode(errors="replace"), item[1]) for item in data if isinstance(item, tuple)]


def list_messages(
    account: EmailAccount,
    limit: int = 25,
    unread_only: bool = False,
    query: str | None = None,
) -> list[dict[str, Any]]:
    """Newest first. `query` matches the sender or the text (server-side search)."""
    if account.provider == "gmail_oauth":
        from . import google_oauth

        try:
            return google_oauth.gmail_list_messages(
                account.user_id, account.account_id, limit=limit, unread_only=unread_only, query=query
            )
        except google_oauth.GoogleOAuthError as exc:
            raise EmailAuthError(str(exc)) from exc
    conn = _imap(account)
    try:
        conn.select("INBOX", readonly=True)
        criteria: list[str] = ["UNSEEN"] if unread_only else []
        if query and query.isascii():
            criteria += ["OR", "FROM", _quote(query), "TEXT", _quote(query)]
        _, data = conn.uid("SEARCH", None, *(criteria or ["ALL"]))
        uids = (data[0] or b"").split()[-max(1, limit):]
        if not uids:
            return []
        _, fetched = conn.uid("FETCH", b",".join(uids).decode(), "(FLAGS BODY.PEEK[HEADER.FIELDS (FROM SUBJECT DATE)])")
    finally:
        conn.logout()
    messages = []
    for meta, header_bytes in _parse_fetch(fetched):
        uid = re.search(r"UID (\d+)", meta)
        flags = re.search(r"FLAGS \(([^)]*)\)", meta)
        headers = email.message_from_bytes(header_bytes, policy=default_policy)
        name, addr = parseaddr(str(headers.get("From", "")))
        messages.append(
            {
                "uid": uid.group(1) if uid else "",
                "from_name": name or addr,
                "from_address": addr,
                "subject": str(headers.get("Subject", "")) or "(no subject)",
                "date": str(headers.get("Date", "")),
                "unread": not (flags and "\\Seen" in flags.group(1)),
            }
        )
    if query and not query.isascii():
        q = query.lower()
        messages = [m for m in messages if q in (m["from_name"] + m["from_address"] + m["subject"]).lower()]
    return list(reversed(messages))


def read_message(account: EmailAccount, uid: str, mark_seen: bool = False) -> dict[str, Any]:
    if account.provider == "gmail_oauth":
        from . import google_oauth

        try:
            return google_oauth.gmail_read_message(account.user_id, account.account_id, uid, mark_seen=mark_seen)
        except google_oauth.GoogleOAuthError as exc:
            raise EmailAuthError(str(exc)) from exc
    conn = _imap(account)
    try:
        conn.select("INBOX", readonly=not mark_seen)
        _, fetched = conn.uid("FETCH", str(uid), "(BODY[])" if mark_seen else "(BODY.PEEK[])")
    finally:
        conn.logout()
    parts = _parse_fetch(fetched)
    if not parts:
        raise LookupError(f"No email with id {uid}.")
    msg = email.message_from_bytes(parts[0][1], policy=default_policy)
    body_part = msg.get_body(preferencelist=("plain", "html"))
    body = ""
    if body_part is not None:
        content = body_part.get_content()
        body = html_to_text(content)[1] if body_part.get_content_subtype() == "html" else content
    attachments = [p.get_filename() for p in msg.iter_attachments() if p.get_filename()]
    name, addr = parseaddr(str(msg.get("From", "")))
    return {
        "uid": str(uid),
        "from_name": name or addr,
        "from_address": addr,
        "to": str(msg.get("To", "")),
        "subject": str(msg.get("Subject", "")) or "(no subject)",
        "date": str(msg.get("Date", "")),
        "message_id": str(msg.get("Message-ID", "")),
        "body": body.strip(),
        "attachments": attachments,
    }


def send_message(account: EmailAccount, to: str, subject: str, body: str, in_reply_to: str | None = None) -> None:
    if account.provider == "gmail_oauth":
        from . import google_oauth

        try:
            google_oauth.gmail_send_message(
                account.user_id, account.account_id, account.address, to, subject, body, in_reply_to=in_reply_to
            )
            return
        except google_oauth.GoogleOAuthError as exc:
            raise EmailAuthError(str(exc)) from exc
    msg = EmailMessage()
    msg["From"] = account.address
    msg["To"] = to
    msg["Subject"] = subject
    if in_reply_to:
        msg["In-Reply-To"] = in_reply_to
        msg["References"] = in_reply_to
    msg.set_content(body)
    conn = _smtp(account)
    try:
        conn.send_message(msg)
    finally:
        conn.quit()
