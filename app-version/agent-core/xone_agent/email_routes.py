"""REST endpoints backing the Email app (and the Assistant's approved email drafts).

A XMANDE user can have more than one connected account; every route below acts on one
specific account identified by `account_id` in the path (no implicit "the" account).
"""

from __future__ import annotations

import asyncio
from typing import Any

from fastapi import APIRouter, HTTPException
from pydantic import BaseModel

from . import email_client
from .identity import CurrentUser

router = APIRouter(prefix="/email")


def _account_summary(account: email_client.EmailAccount) -> dict[str, Any]:
    return {
        "id": account.account_id,
        "address": account.address,
        "provider": account.provider,
        "imap_host": account.imap_host,
    }


def _account_or_404(user_id: int, account_id: str) -> email_client.EmailAccount:
    account = email_client.get_account(user_id, account_id)
    if account is None:
        raise HTTPException(status_code=404, detail=f"No connected email account '{account_id}'.")
    return account


@router.get("/accounts")
async def list_accounts(user_id: CurrentUser) -> dict[str, Any]:
    accounts = email_client.list_accounts(user_id)
    return {"accounts": [_account_summary(a) for a in accounts], "presets": sorted(email_client.PRESETS)}


class AccountRequest(BaseModel):
    provider: str
    address: str
    password: str
    imap_host: str | None = None
    imap_port: int | None = None
    smtp_host: str | None = None
    smtp_port: int | None = None


@router.post("/accounts")
async def connect_account(req: AccountRequest, user_id: CurrentUser) -> dict[str, Any]:
    try:
        account = email_client.build_account(
            req.provider,
            req.address,
            req.password,
            imap_host=req.imap_host,
            imap_port=req.imap_port,
            smtp_host=req.smtp_host,
            smtp_port=req.smtp_port,
        )
        await asyncio.to_thread(email_client.verify_account, account)
        saved = email_client.upsert_account(user_id, account)
    except (ValueError, email_client.EmailAuthError, OSError) as exc:
        raise HTTPException(status_code=400, detail=str(exc)) from exc
    return _account_summary(saved)


@router.delete("/accounts/{account_id}")
async def disconnect_account(account_id: str, user_id: CurrentUser) -> dict[str, str]:
    if not email_client.delete_account(user_id, account_id):
        raise HTTPException(status_code=404, detail=f"No connected email account '{account_id}'.")
    return {"status": "disconnected"}


@router.get("/accounts/{account_id}/messages")
async def messages(
    account_id: str, user_id: CurrentUser, limit: int = 30, unread_only: bool = False, query: str | None = None
) -> list[dict[str, Any]]:
    account = _account_or_404(user_id, account_id)
    try:
        return await asyncio.to_thread(email_client.list_messages, account, limit, unread_only, query)
    except (email_client.EmailAuthError, OSError) as exc:
        raise HTTPException(status_code=400, detail=str(exc)) from exc


@router.get("/accounts/{account_id}/messages/{uid}")
async def message(account_id: str, uid: str, user_id: CurrentUser) -> dict[str, Any]:
    account = _account_or_404(user_id, account_id)
    try:
        return await asyncio.to_thread(email_client.read_message, account, uid, True)
    except LookupError as exc:
        raise HTTPException(status_code=404, detail=str(exc)) from exc
    except (email_client.EmailAuthError, OSError) as exc:
        raise HTTPException(status_code=400, detail=str(exc)) from exc


class SendRequest(BaseModel):
    to: str
    subject: str
    body: str
    in_reply_to: str | None = None


@router.post("/accounts/{account_id}/send")
async def send(account_id: str, req: SendRequest, user_id: CurrentUser) -> dict[str, str]:
    account = _account_or_404(user_id, account_id)
    if "@" not in req.to:
        raise HTTPException(status_code=400, detail=f"'{req.to}' isn't an email address.")
    try:
        await asyncio.to_thread(email_client.send_message, account, req.to, req.subject, req.body, req.in_reply_to)
    except (email_client.EmailAuthError, OSError, ValueError) as exc:
        raise HTTPException(status_code=400, detail=str(exc)) from exc
    return {"status": "sent"}
