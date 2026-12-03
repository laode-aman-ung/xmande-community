"""REST endpoints backing the Telegram app and its login flow (Phone+OTP and QR Code).

All local-only (127.0.0.1), mounted into the same agent-core FastAPI app
as everything else in server.py. See telegram_client.py for the actual
Telethon wiring and why sessions live in the OS keyring (scoped per XMANDE user_id).
The user is always the one proven by the request's XMANDE login token (identity.py).
"""

from __future__ import annotations

import asyncio
import contextlib
import secrets
from dataclasses import dataclass
from typing import Any

import segno
from fastapi import APIRouter, HTTPException
from pydantic import BaseModel
from telethon.errors import (
    PhoneCodeExpiredError,
    PhoneCodeInvalidError,
    SessionPasswordNeededError,
)

from . import telegram_client
from .identity import CurrentUser

router = APIRouter(prefix="/telegram")


def _configured_or_400() -> None:
    if not telegram_client.has_credentials():
        raise HTTPException(status_code=400, detail=str(telegram_client.TelegramNotConfigured()))


class CredentialsRequest(BaseModel):
    api_id: str
    api_hash: str


@router.post("/credentials")
async def save_credentials(req: CredentialsRequest) -> dict[str, str]:
    telegram_client.save_credentials(req.api_id, req.api_hash)
    return {"status": "saved"}


@router.get("/status")
async def status(user_id: CurrentUser) -> dict[str, bool]:
    return {
        "configured": telegram_client.has_credentials(),
        "logged_in": telegram_client.is_logged_in(user_id=user_id),
    }


@router.post("/logout")
async def logout(user_id: CurrentUser) -> dict[str, str]:
    telegram_client.logout(user_id=user_id)
    return {"status": "logged_out"}


class SendCodeRequest(BaseModel):
    phone: str


@router.post("/auth/send_code")
async def send_code(req: SendCodeRequest) -> dict[str, str]:
    _configured_or_400()
    client = telegram_client.new_client("")
    await client.connect()
    try:
        result = await client.send_code_request(req.phone)
    except Exception as exc:  # noqa: BLE001
        await client.disconnect()
        raise HTTPException(status_code=400, detail=str(exc)) from exc
    session_str = client.session.save()
    await client.disconnect()
    return {"phone_code_hash": result.phone_code_hash, "session": session_str}


class SignInRequest(BaseModel):
    session: str
    phone: str | None = None
    code: str | None = None
    phone_code_hash: str | None = None
    password: str | None = None


@router.post("/auth/sign_in")
async def sign_in(req: SignInRequest, user_id: CurrentUser) -> dict[str, str]:
    client = telegram_client.new_client(req.session)
    await client.connect()
    try:
        if req.password is not None:
            await client.sign_in(password=req.password)
        else:
            if not req.phone or not req.code or not req.phone_code_hash:
                await client.disconnect()
                raise HTTPException(status_code=400, detail="Missing phone/code/phone_code_hash")
            await client.sign_in(phone=req.phone, code=req.code, phone_code_hash=req.phone_code_hash)
    except SessionPasswordNeededError:
        session_str = client.session.save()
        await client.disconnect()
        return {"status": "needs_password", "session": session_str}
    except (PhoneCodeInvalidError, PhoneCodeExpiredError) as exc:
        await client.disconnect()
        raise HTTPException(status_code=400, detail=str(exc)) from exc
    except HTTPException:
        raise
    except Exception as exc:  # noqa: BLE001
        await client.disconnect()
        raise HTTPException(status_code=400, detail=str(exc)) from exc

    session_str = client.session.save()
    telegram_client.save_session(session_str, user_id=user_id)
    me = await client.get_me()
    await client.disconnect()
    return {"status": "ok", "username": me.username or "", "first_name": me.first_name or ""}


# --- QR Code login (Telethon client.qr_login) ---


@dataclass
class _QrPending:
    client: Any
    task: asyncio.Task[None] | None = None
    status: str = "pending"  # pending | ok | needs_password | expired | error
    session: str | None = None
    error: str | None = None


_qr_sessions: dict[str, _QrPending] = {}
_QR_TIMEOUT_S = 120


async def _wait_for_qr(qr_id: str, qr_login: Any, user_id: int) -> None:
    entry = _qr_sessions.get(qr_id)
    if entry is None:
        return
    client = entry.client
    try:
        await qr_login.wait(timeout=_QR_TIMEOUT_S)
        session_str = client.session.save()
        telegram_client.save_session(session_str, user_id=user_id)
        entry.status = "ok"
    except SessionPasswordNeededError:
        entry.session = client.session.save()
        entry.status = "needs_password"
    except asyncio.TimeoutError:
        entry.status = "expired"
    except asyncio.CancelledError:
        entry.status = "expired"
        raise
    except Exception as exc:  # noqa: BLE001
        entry.status = "error"
        entry.error = str(exc)
    finally:
        with contextlib.suppress(Exception):
            await client.disconnect()


@router.post("/auth/qr/start")
async def qr_start(user_id: CurrentUser) -> dict[str, str]:
    _configured_or_400()
    client = telegram_client.new_client("")
    await client.connect()
    try:
        qr_login = await client.qr_login()
    except Exception as exc:  # noqa: BLE001
        await client.disconnect()
        raise HTTPException(status_code=400, detail=str(exc)) from exc

    qr_id = secrets.token_urlsafe(12)
    entry = _QrPending(client=client)
    _qr_sessions[qr_id] = entry
    entry.task = asyncio.create_task(_wait_for_qr(qr_id, qr_login, user_id))

    qr_svg_data_url = segno.make(qr_login.url).svg_data_uri(scale=6, border=2, dark="#111111", light="#ffffff")
    return {
        "qr_id": qr_id,
        "url": qr_login.url,
        "qr_svg_data_url": qr_svg_data_url,
    }


@router.get("/auth/qr/poll")
async def qr_poll(qr_id: str) -> dict[str, str | None]:
    entry = _qr_sessions.get(qr_id)
    if entry is None:
        return {"status": "expired", "session": None, "error": None}
    result = {"status": entry.status, "session": entry.session, "error": entry.error}
    if entry.status != "pending":
        _qr_sessions.pop(qr_id, None)
    return result


class QrCancelRequest(BaseModel):
    qr_id: str


@router.post("/auth/qr/cancel")
async def qr_cancel(req: QrCancelRequest) -> dict[str, str]:
    entry = _qr_sessions.pop(req.qr_id, None)
    if entry is not None:
        if entry.task and not entry.task.done():
            entry.task.cancel()
        with contextlib.suppress(Exception):
            await entry.client.disconnect()
    return {"status": "cancelled"}


@router.get("/contacts")
async def contacts(user_id: CurrentUser) -> list[dict]:
    try:
        return await telegram_client.list_contacts(user_id=user_id)
    except (telegram_client.TelegramNotConfigured, telegram_client.TelegramNotLoggedIn) as exc:
        raise HTTPException(status_code=400, detail=str(exc)) from exc


@router.get("/dialogs")
async def dialogs(user_id: CurrentUser, limit: int = 50) -> list[dict]:
    try:
        return await telegram_client.list_dialogs(limit=limit, user_id=user_id)
    except (telegram_client.TelegramNotConfigured, telegram_client.TelegramNotLoggedIn) as exc:
        raise HTTPException(status_code=400, detail=str(exc)) from exc


@router.get("/messages")
async def messages(dialog_id: int, user_id: CurrentUser, limit: int = 40) -> list[dict]:
    try:
        return await telegram_client.fetch_messages(dialog_id, limit=limit, user_id=user_id)
    except (telegram_client.TelegramNotConfigured, telegram_client.TelegramNotLoggedIn) as exc:
        raise HTTPException(status_code=400, detail=str(exc)) from exc


class SendRequest(BaseModel):
    text: str
    dialog_id: int | None = None
    to: str | None = None


@router.post("/send")
async def send(req: SendRequest, user_id: CurrentUser) -> dict[str, str]:
    """Send either to a known `dialog_id` (the Telegram app itself, which already has it from
    the dialog list) or by resolving a `to` name (the assistant's draft card, which only knows
    a name typed/approved by the user)."""
    try:
        if req.dialog_id is not None:
            await telegram_client.send_text(req.dialog_id, req.text, user_id=user_id)
            return {"status": "sent"}
        if not req.to:
            raise HTTPException(status_code=400, detail="Provide either 'dialog_id' or 'to'.")
        matches = await telegram_client.find_dialog(req.to, user_id=user_id)
    except (telegram_client.TelegramNotConfigured, telegram_client.TelegramNotLoggedIn) as exc:
        raise HTTPException(status_code=400, detail=str(exc)) from exc
    if not matches:
        raise HTTPException(status_code=400, detail=f"No Telegram chat/group/channel matches '{req.to}'.")
    if len(matches) > 1:
        options = ", ".join(f"{d['name']} ({d['kind']})" for d in matches)
        raise HTTPException(status_code=400, detail=f"'{req.to}' is ambiguous: {options}.")
    await telegram_client.send_text(matches[0]["id"], req.text, user_id=user_id)
    return {"status": "sent"}
