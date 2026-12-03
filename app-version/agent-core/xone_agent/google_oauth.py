"""Google OAuth 2.0 (PKCE loopback) + Gmail REST API + Google Drive REST API.

The app-level OAuth Client ID is normally bundled once via .env (GOOGLE_OAUTH_CLIENT_ID /
GOOGLE_OAUTH_CLIENT_SECRET, see paths.read_dotenv_value) the same way Telegram's api_id/
api_hash is, so end users never have to create their own Google Cloud project. A per-
installation fallback (saved through the Settings UI) is still supported via ``config.py``.

A XMANDE user can connect more than one Google account at once. Non-secret account metadata
(email, granted scopes) lives in a JSON index file per user (`google_accounts_<uID>.json`,
same shape as mcp_store.py/email_client.py); each account's token blob (access/refresh
token — the actual secret) lives separately in the OS keyring, keyed by its own
`account_id`, never written to that JSON file.
"""

from __future__ import annotations

import base64
import hashlib
import json
import secrets
import threading
import time
from dataclasses import dataclass
from email.message import EmailMessage
from email.utils import parseaddr
from http.server import BaseHTTPRequestHandler, HTTPServer
from io import BytesIO
from pathlib import Path
from typing import Any
from urllib.parse import parse_qs, urlencode, urlparse

import httpx
import keyring
import keyring.errors

from ._bundled_defaults import get_default as _get_bundled_default
from .config import clear_api_key, get_api_key, set_api_key
from .paths import data_dir, read_dotenv_value, slugify, user_scope
from .text_utils import html_to_text

GOOGLE_AUTH_URL = "https://accounts.google.com/o/oauth2/v2/auth"
GOOGLE_TOKEN_URL = "https://oauth2.googleapis.com/token"
GOOGLE_USERINFO_URL = "https://www.googleapis.com/oauth2/v2/userinfo"
GMAIL_API_BASE = "https://gmail.googleapis.com/gmail/v1/users/me"
DRIVE_API_BASE = "https://www.googleapis.com/drive/v3"

DEFAULT_SCOPES = [
    "openid",
    "email",
    "https://www.googleapis.com/auth/gmail.readonly",
    "https://www.googleapis.com/auth/gmail.send",
    "https://www.googleapis.com/auth/drive.readonly",
]

_CLIENT_KEY = "google_oauth_client"
_TIMEOUT_S = 25
_KEYRING_SERVICE = "xone-google-accounts"


class GoogleOAuthError(RuntimeError):
    """Missing OAuth config, auth failure, or Google API error."""


@dataclass
class GoogleAccount:
    account_id: str
    user_id: int | None
    email: str
    scopes: list[str]
    connected_at: float = 0.0


def load_client_config() -> dict[str, str] | None:
    # App-level Google OAuth Client ID (owned by the XMANDE app/developer, not per end-user) —
    # bundled once via .env the same way Telegram's api_id/api_hash is, so end users never
    # have to create their own Google Cloud project just to sign in to Gmail.
    env_id = read_dotenv_value("GOOGLE_OAUTH_CLIENT_ID")
    if env_id:
        env_secret = read_dotenv_value("GOOGLE_OAUTH_CLIENT_SECRET") or ""
        return {"client_id": env_id, "client_secret": env_secret}
    raw = get_api_key(_CLIENT_KEY)
    if raw:
        try:
            data = json.loads(raw)
            if isinstance(data, dict) and data.get("client_id"):
                return data
        except Exception:  # noqa: BLE001
            pass
    bundled_id = _get_bundled_default("GOOGLE_OAUTH_CLIENT_ID")
    if bundled_id:
        return {"client_id": bundled_id, "client_secret": _get_bundled_default("GOOGLE_OAUTH_CLIENT_SECRET")}
    return None


def save_client_config(client_id: str, client_secret: str = "") -> None:
    cid = client_id.strip()
    if not cid:
        raise ValueError("Client ID is required.")
    set_api_key(_CLIENT_KEY, json.dumps({"client_id": cid, "client_secret": client_secret.strip()}))


def client_status() -> dict[str, Any]:
    """App-level status only — see `list_accounts` for per-account connection state."""
    return {"client_configured": load_client_config() is not None}


def _account_id_for(email: str) -> str:
    return slugify(email.strip().lower(), fallback="account")


def _store_path(user_id: int | None) -> Path:
    return data_dir() / f"google_accounts_{user_scope(user_id)}.json"


def _secret_name(user_id: int, account_id: str) -> str:
    return f"u{user_id}:{account_id}:tokens"


def _set_secret(user_id: int, account_id: str, tokens: dict[str, Any]) -> None:
    keyring.set_password(_KEYRING_SERVICE, _secret_name(user_id, account_id), json.dumps(tokens))


def _get_secret(user_id: int, account_id: str) -> dict[str, Any] | None:
    try:
        raw = keyring.get_password(_KEYRING_SERVICE, _secret_name(user_id, account_id))
    except keyring.errors.KeyringError:
        return None
    if not raw:
        return None
    try:
        data = json.loads(raw)
        return data if isinstance(data, dict) else None
    except (ValueError, TypeError):
        return None


def _delete_secret(user_id: int, account_id: str) -> None:
    try:
        keyring.delete_password(_KEYRING_SERVICE, _secret_name(user_id, account_id))
    except keyring.errors.KeyringError:
        pass


def _to_index_dict(account: GoogleAccount) -> dict[str, Any]:
    return {
        "account_id": account.account_id,
        "email": account.email,
        "scopes": account.scopes,
        "connected_at": account.connected_at,
    }


def _from_index_dict(raw: dict[str, Any], user_id: int) -> GoogleAccount:
    return GoogleAccount(
        account_id=str(raw.get("account_id") or ""),
        user_id=user_id,
        email=str(raw.get("email") or ""),
        scopes=[str(s) for s in (raw.get("scopes") or [])],
        connected_at=float(raw.get("connected_at") or 0.0),
    )


def _migrate_legacy(user_id: int) -> None:
    """Fold the old single-slot `google_oauth_tokens_<uID>` keyring entry (pre-multi-account)
    into the new per-account store, then clear it — a one-time, idempotent upgrade step."""
    legacy_key = f"google_oauth_tokens_{user_scope(user_id)}"
    raw = get_api_key(legacy_key)
    if not raw:
        return
    # Clear first: upsert_account below calls list_accounts -> _load_raw -> this function
    # again, and without the key already gone that recurses forever.
    clear_api_key(legacy_key)
    try:
        data = json.loads(raw)
    except (ValueError, TypeError):
        return
    if isinstance(data, dict) and data.get("access_token"):
        try:
            upsert_account(user_id, data)
        except ValueError:
            pass


def _load_raw(user_id: int | None) -> list[GoogleAccount]:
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


def _save_raw(user_id: int | None, items: list[GoogleAccount]) -> None:
    path = _store_path(user_id)
    path.write_text(json.dumps([_to_index_dict(a) for a in items], indent=2), encoding="utf-8")


def list_accounts(user_id: int | None) -> list[GoogleAccount]:
    return _load_raw(user_id)


def get_account(user_id: int | None, account_id: str) -> GoogleAccount | None:
    for account in list_accounts(user_id):
        if account.account_id == account_id:
            return account
    return None


def resolve_account(user_id: int | None, hint: str | None) -> tuple[GoogleAccount | None, list[GoogleAccount]]:
    """Pick the Google account a tool call means — same "ask, don't guess" rule as
    email_client.resolve_account: exactly one connected account is used regardless of
    `hint`; otherwise `hint` (an email or account_id) must match one, case-insensitively."""
    accounts = list_accounts(user_id)
    if len(accounts) == 1:
        return accounts[0], accounts
    if not hint:
        return None, accounts
    needle = hint.strip().lower()
    for account in accounts:
        if account.email.lower() == needle or account.account_id == needle:
            return account, accounts
    return None, accounts


def upsert_account(user_id: int | None, tokens: dict[str, Any]) -> GoogleAccount:
    email = str(tokens.get("email") or "").strip()
    if not email:
        raise GoogleOAuthError("Google did not return an account email.")
    items = list_accounts(user_id)  # raises if user_id is None, before we rely on it below
    uid = int(user_id)  # type: ignore[arg-type]
    account_id = _account_id_for(email)

    from . import email_client

    already = any(a.account_id == account_id for a in items)
    if not already and any(i.account_id == account_id for i in email_client.list_imap_accounts(uid)):
        raise ValueError(
            f"{email} is already connected as an IMAP email account. Disconnect it there first, "
            "or just reconnect through Google to update it."
        )

    existing = next((a for a in items if a.account_id == account_id), None)
    account = GoogleAccount(
        account_id=account_id,
        user_id=uid,
        email=email,
        scopes=[str(s) for s in (tokens.get("scopes") or [])],
        connected_at=existing.connected_at if existing else time.time(),
    )
    _set_secret(uid, account_id, tokens)
    if existing:
        items = [account if a.account_id == account_id else a for a in items]
    else:
        items.append(account)
    _save_raw(uid, items)
    return account


def delete_account(user_id: int | None, account_id: str) -> bool:
    items = list_accounts(user_id)  # raises if user_id is None, before we rely on it below
    uid = int(user_id)  # type: ignore[arg-type]
    remaining = [a for a in items if a.account_id != account_id]
    if len(remaining) == len(items):
        return False
    _delete_secret(uid, account_id)
    _save_raw(uid, remaining)
    return True


def load_tokens(user_id: int | None, account_id: str) -> dict[str, Any] | None:
    return _get_secret(int(user_id), account_id)  # type: ignore[arg-type]


def save_tokens(user_id: int | None, account_id: str, tokens: dict[str, Any]) -> None:
    _set_secret(int(user_id), account_id, tokens)  # type: ignore[arg-type]


def _pkce_pair() -> tuple[str, str]:
    verifier = base64.urlsafe_b64encode(secrets.token_bytes(32)).decode().rstrip("=")
    digest = hashlib.sha256(verifier.encode()).digest()
    challenge = base64.urlsafe_b64encode(digest).decode().rstrip("=")
    return verifier, challenge


def _exchange_code(
    client: dict[str, str], code: str, redirect_uri: str, verifier: str
) -> dict[str, Any]:
    payload: dict[str, str] = {
        "client_id": client["client_id"],
        "code": code,
        "code_verifier": verifier,
        "grant_type": "authorization_code",
        "redirect_uri": redirect_uri,
    }
    if client.get("client_secret"):
        payload["client_secret"] = client["client_secret"]
    with httpx.Client(timeout=_TIMEOUT_S) as http:
        res = http.post(GOOGLE_TOKEN_URL, data=payload)
        if res.status_code >= 400:
            raise GoogleOAuthError(f"Token exchange failed ({res.status_code}): {res.text}")
        data = res.json()
        access_token = str(data.get("access_token") or "")
        if not access_token:
            raise GoogleOAuthError("Google returned no access_token.")
        user_email = ""
        u_res = http.get(GOOGLE_USERINFO_URL, headers={"Authorization": f"Bearer {access_token}"})
        if u_res.status_code < 400:
            user_email = str(u_res.json().get("email") or "")
    expires_in = int(data.get("expires_in") or 3600)
    scopes = str(data.get("scope") or "").split() or list(DEFAULT_SCOPES)
    return {
        "access_token": access_token,
        "refresh_token": str(data.get("refresh_token") or ""),
        "expires_at": time.time() + expires_in,
        "email": user_email,
        "scopes": scopes,
    }


def start_oauth_flow(user_id: int | None) -> dict[str, str]:
    """Start a local loopback callback server and return the Google OAuth consent URL.

    On a successful callback this saves the new account itself (via `upsert_account`) —
    additive, never clobbering any other Google account already connected for this user.
    """
    client = load_client_config()
    if client is None:
        raise GoogleOAuthError(
            "Google OAuth Client ID is not configured yet. Add a Desktop OAuth Client ID first."
        )
    verifier, challenge = _pkce_pair()
    state = secrets.token_urlsafe(24)

    class _Handler(BaseHTTPRequestHandler):
        def log_message(self, format: str, *args: Any) -> None:  # noqa: A002
            return

        def do_GET(self) -> None:  # noqa: N802
            parsed = urlparse(self.path)
            if parsed.path != "/callback":
                self.send_response(404)
                self.end_headers()
                return
            qs = parse_qs(parsed.query)
            err = qs.get("error", [None])[0]
            code = qs.get("code", [None])[0]
            got_state = qs.get("state", [None])[0]
            if err or not code or got_state != state:
                msg = err or "Authorization failed or state mismatch."
                body = f"<html><body style='font-family:system-ui;padding:32px'><h3>Google sign-in failed</h3><p>{msg}</p></body></html>".encode()
                self.send_response(400)
                self.send_header("Content-Type", "text/html; charset=utf-8")
                self.end_headers()
                self.wfile.write(body)
                return
            try:
                tokens = _exchange_code(client, code, redirect_uri, verifier)
                upsert_account(user_id, tokens)
                body = (
                    "<html><body style='font-family:system-ui;padding:32px'>"
                    "<h3>Connected to XMANDE!</h3>"
                    "<p>You can close this browser tab and return to XMANDE.</p>"
                    "</body></html>"
                ).encode()
                self.send_response(200)
            except Exception as exc:  # noqa: BLE001
                body = f"<html><body style='font-family:system-ui;padding:32px'><h3>Connection error</h3><p>{exc}</p></body></html>".encode()
                self.send_response(500)
            self.send_header("Content-Type", "text/html; charset=utf-8")
            self.end_headers()
            self.wfile.write(body)
            threading.Thread(target=server.shutdown, daemon=True).start()

    server = HTTPServer(("127.0.0.1", 0), _Handler)
    port = server.server_address[1]
    redirect_uri = f"http://127.0.0.1:{port}/callback"

    def _serve() -> None:
        timer = threading.Timer(300.0, server.shutdown)
        timer.daemon = True
        timer.start()
        try:
            server.serve_forever()
        finally:
            timer.cancel()
            server.server_close()

    threading.Thread(target=_serve, daemon=True).start()

    params = urlencode(
        {
            "client_id": client["client_id"],
            "redirect_uri": redirect_uri,
            "response_type": "code",
            "scope": " ".join(DEFAULT_SCOPES),
            "access_type": "offline",
            "prompt": "consent",
            "code_challenge": challenge,
            "code_challenge_method": "S256",
            "state": state,
        }
    )
    return {"auth_url": f"{GOOGLE_AUTH_URL}?{params}", "redirect_uri": redirect_uri}


def get_valid_access_token(user_id: int | None, account_id: str) -> str:
    tokens = load_tokens(user_id, account_id)
    if not tokens:
        raise GoogleOAuthError("Google account is not connected. Sign in with Google first.")
    expires_at = float(tokens.get("expires_at") or 0)
    if expires_at > time.time() + 60:
        return str(tokens["access_token"])
    refresh = str(tokens.get("refresh_token") or "")
    client = load_client_config()
    if not refresh or not client:
        raise GoogleOAuthError("Google session expired. Please sign in with Google again.")
    payload: dict[str, str] = {
        "client_id": client["client_id"],
        "refresh_token": refresh,
        "grant_type": "refresh_token",
    }
    if client.get("client_secret"):
        payload["client_secret"] = client["client_secret"]
    with httpx.Client(timeout=_TIMEOUT_S) as http:
        res = http.post(GOOGLE_TOKEN_URL, data=payload)
        if res.status_code >= 400:
            raise GoogleOAuthError(f"Token refresh failed ({res.status_code}). Please sign in again.")
        data = res.json()
    tokens["access_token"] = str(data["access_token"])
    tokens["expires_at"] = time.time() + int(data.get("expires_in") or 3600)
    if data.get("refresh_token"):
        tokens["refresh_token"] = str(data["refresh_token"])
    save_tokens(user_id, account_id, tokens)
    return str(tokens["access_token"])


# --- Gmail REST API ---


def _gmail_headers(user_id: int | None, account_id: str) -> dict[str, str]:
    return {"Authorization": f"Bearer {get_valid_access_token(user_id, account_id)}"}


def _header_val(headers: list[dict[str, str]], name: str) -> str:
    target = name.lower()
    for h in headers:
        if str(h.get("name", "")).lower() == target:
            return str(h.get("value", ""))
    return ""


def _decode_b64url(data: str) -> bytes:
    padded = data + "=" * (-len(data) % 4)
    return base64.urlsafe_b64decode(padded.encode())


def _extract_gmail_body(payload: dict[str, Any]) -> tuple[str, list[str]]:
    plain = ""
    html = ""
    attachments: list[str] = []

    def _walk(part: dict[str, Any]) -> None:
        nonlocal plain, html
        filename = str(part.get("filename") or "")
        if filename:
            attachments.append(filename)
        mime = str(part.get("mimeType") or "").lower()
        body_data = str((part.get("body") or {}).get("data") or "")
        if body_data and mime == "text/plain" and not plain:
            plain = _decode_b64url(body_data).decode(errors="replace")
        elif body_data and mime == "text/html" and not html:
            html = _decode_b64url(body_data).decode(errors="replace")
        for sub in part.get("parts") or []:
            if isinstance(sub, dict):
                _walk(sub)

    _walk(payload)
    text = plain or (html_to_text(html)[1] if html else "")
    return text.strip(), attachments


def gmail_list_messages(
    user_id: int | None,
    account_id: str,
    limit: int = 25,
    unread_only: bool = False,
    query: str | None = None,
) -> list[dict[str, Any]]:
    headers = _gmail_headers(user_id, account_id)
    q_parts: list[str] = []
    if unread_only:
        q_parts.append("is:unread")
    if query:
        q_parts.append(query)
    params: dict[str, Any] = {"maxResults": max(1, min(limit, 50)), "labelIds": "INBOX"}
    if q_parts:
        params["q"] = " ".join(q_parts)
    with httpx.Client(timeout=_TIMEOUT_S) as http:
        res = http.get(f"{GMAIL_API_BASE}/messages", headers=headers, params=params)
        if res.status_code >= 400:
            raise GoogleOAuthError(f"Gmail list failed ({res.status_code}): {res.text}")
        items = res.json().get("messages") or []
        out: list[dict[str, Any]] = []
        for item in items:
            mid = str(item.get("id") or "")
            if not mid:
                continue
            m_res = http.get(
                f"{GMAIL_API_BASE}/messages/{mid}",
                headers=headers,
                params={"format": "metadata", "metadataHeaders": ["From", "Subject", "Date"]},
            )
            if m_res.status_code >= 400:
                continue
            msg = m_res.json()
            hdrs = (msg.get("payload") or {}).get("headers") or []
            name, addr = parseaddr(_header_val(hdrs, "From"))
            labels = msg.get("labelIds") or []
            out.append(
                {
                    "uid": mid,
                    "from_name": name or addr,
                    "from_address": addr,
                    "subject": _header_val(hdrs, "Subject") or "(no subject)",
                    "date": _header_val(hdrs, "Date"),
                    "unread": "UNREAD" in labels,
                }
            )
    return out


def gmail_read_message(user_id: int | None, account_id: str, uid: str, mark_seen: bool = False) -> dict[str, Any]:
    headers = _gmail_headers(user_id, account_id)
    with httpx.Client(timeout=_TIMEOUT_S) as http:
        res = http.get(f"{GMAIL_API_BASE}/messages/{uid}", headers=headers, params={"format": "full"})
        if res.status_code == 404:
            raise LookupError(f"No email with id {uid}.")
        if res.status_code >= 400:
            raise GoogleOAuthError(f"Gmail read failed ({res.status_code}): {res.text}")
        msg = res.json()
        if mark_seen and "UNREAD" in (msg.get("labelIds") or []):
            http.post(
                f"{GMAIL_API_BASE}/messages/{uid}/modify",
                headers=headers,
                json={"removeLabelIds": ["UNREAD"]},
            )
    payload = msg.get("payload") or {}
    hdrs = payload.get("headers") or []
    body, attachments = _extract_gmail_body(payload)
    name, addr = parseaddr(_header_val(hdrs, "From"))
    return {
        "uid": str(uid),
        "from_name": name or addr,
        "from_address": addr,
        "to": _header_val(hdrs, "To"),
        "subject": _header_val(hdrs, "Subject") or "(no subject)",
        "date": _header_val(hdrs, "Date"),
        "message_id": _header_val(hdrs, "Message-ID"),
        "body": body,
        "attachments": attachments,
    }


def gmail_send_message(
    user_id: int | None,
    account_id: str,
    from_address: str,
    to: str,
    subject: str,
    body: str,
    in_reply_to: str | None = None,
) -> None:
    msg = EmailMessage()
    if from_address:
        msg["From"] = from_address
    msg["To"] = to
    msg["Subject"] = subject
    if in_reply_to:
        msg["In-Reply-To"] = in_reply_to
        msg["References"] = in_reply_to
    msg.set_content(body)
    raw = base64.urlsafe_b64encode(msg.as_bytes()).decode().rstrip("=")
    with httpx.Client(timeout=_TIMEOUT_S) as http:
        res = http.post(
            f"{GMAIL_API_BASE}/messages/send", headers=_gmail_headers(user_id, account_id), json={"raw": raw}
        )
        if res.status_code >= 400:
            raise GoogleOAuthError(f"Gmail send failed ({res.status_code}): {res.text}")


# --- Google Drive REST API ---


def drive_list_files(
    user_id: int | None, account_id: str, query: str | None = None, page_size: int = 25
) -> list[dict[str, Any]]:
    headers = _gmail_headers(user_id, account_id)
    q_parts = ["trashed = false"]
    if query and query.strip():
        escaped = query.strip().replace("'", "\\'")
        q_parts.append(f"(name contains '{escaped}' or fullText contains '{escaped}')")
    params = {
        "pageSize": max(1, min(page_size, 50)),
        "q": " and ".join(q_parts),
        "fields": "files(id,name,mimeType,modifiedTime,size,webViewLink)",
        "orderBy": "modifiedTime desc",
    }
    with httpx.Client(timeout=_TIMEOUT_S) as http:
        res = http.get(f"{DRIVE_API_BASE}/files", headers=headers, params=params)
        if res.status_code >= 400:
            raise GoogleOAuthError(f"Google Drive list failed ({res.status_code}): {res.text}")
        return list(res.json().get("files") or [])


_EXPORT_MIME: dict[str, str] = {
    "application/vnd.google-apps.document": "text/plain",
    "application/vnd.google-apps.spreadsheet": "text/csv",
    "application/vnd.google-apps.presentation": "text/plain",
}


def drive_read_file(user_id: int | None, account_id: str, file_id: str, max_chars: int = 20000) -> dict[str, Any]:
    headers = _gmail_headers(user_id, account_id)
    with httpx.Client(timeout=_TIMEOUT_S) as http:
        meta_res = http.get(
            f"{DRIVE_API_BASE}/files/{file_id}",
            headers=headers,
            params={"fields": "id,name,mimeType,size,webViewLink"},
        )
        if meta_res.status_code >= 400:
            raise GoogleOAuthError(f"Google Drive metadata failed ({meta_res.status_code}): {meta_res.text}")
        meta = meta_res.json()
        mime = str(meta.get("mimeType") or "")
        name = str(meta.get("name") or file_id)
        if mime in _EXPORT_MIME:
            res = http.get(
                f"{DRIVE_API_BASE}/files/{file_id}/export",
                headers=headers,
                params={"mimeType": _EXPORT_MIME[mime]},
            )
            if res.status_code >= 400:
                raise GoogleOAuthError(f"Google Drive export failed ({res.status_code}): {res.text}")
            text = res.text
        else:
            res = http.get(f"{DRIVE_API_BASE}/files/{file_id}", headers=headers, params={"alt": "media"})
            if res.status_code >= 400:
                raise GoogleOAuthError(f"Google Drive download failed ({res.status_code}): {res.text}")
            if mime == "application/pdf" or name.lower().endswith(".pdf"):
                from pypdf import PdfReader

                reader = PdfReader(BytesIO(res.content))
                text = "\n\n".join(page.extract_text() or "" for page in reader.pages)
            elif mime.startswith("text/") or mime in ("application/json", "application/xml"):
                text = res.text
            else:
                text = f"(Binary file: {name}, mimeType={mime}, size={len(res.content)} bytes)"
    if len(text) > max_chars:
        text = text[:max_chars] + f"\n\n[Truncated at {max_chars} chars]"
    return {"id": file_id, "name": name, "mimeType": mime, "content": text.strip()}
