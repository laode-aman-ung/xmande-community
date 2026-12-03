"""REST endpoints for Google OAuth 2.0 (Gmail + Google Drive).

A XMANDE user can connect more than one Google account; account-scoped routes below take an
`account_id` in the path (no implicit "the" account).
"""

from __future__ import annotations

import asyncio
from typing import Any

from fastapi import APIRouter, HTTPException
from pydantic import BaseModel

from . import google_oauth
from .identity import CurrentUser

router = APIRouter(prefix="/google")


def _account_summary(account: google_oauth.GoogleAccount) -> dict[str, Any]:
    scopes = account.scopes
    return {
        "id": account.account_id,
        "email": account.email,
        "scopes": scopes,
        "gmail_enabled": any("gmail" in s for s in scopes),
        "drive_enabled": any("drive" in s for s in scopes),
    }


@router.get("/oauth/status")
async def oauth_status(_user_id: CurrentUser) -> dict[str, Any]:
    return google_oauth.client_status()


@router.get("/oauth/accounts")
async def list_oauth_accounts(user_id: CurrentUser) -> dict[str, Any]:
    return {"accounts": [_account_summary(a) for a in google_oauth.list_accounts(user_id)]}


class OAuthConfigRequest(BaseModel):
    client_id: str
    client_secret: str = ""


@router.post("/oauth/config")
async def save_oauth_config(req: OAuthConfigRequest, _user_id: CurrentUser) -> dict[str, str]:
    try:
        google_oauth.save_client_config(req.client_id, req.client_secret)
    except ValueError as exc:
        raise HTTPException(status_code=400, detail=str(exc)) from exc
    return {"status": "saved"}


@router.post("/oauth/start")
async def start_oauth(user_id: CurrentUser) -> dict[str, str]:
    try:
        return google_oauth.start_oauth_flow(user_id)
    except google_oauth.GoogleOAuthError as exc:
        raise HTTPException(status_code=400, detail=str(exc)) from exc


@router.delete("/oauth/accounts/{account_id}")
async def disconnect_oauth_account(account_id: str, user_id: CurrentUser) -> dict[str, str]:
    if not google_oauth.delete_account(user_id, account_id):
        raise HTTPException(status_code=404, detail=f"No connected Google account '{account_id}'.")
    return {"status": "disconnected"}


@router.get("/drive/accounts/{account_id}/files")
async def drive_files(account_id: str, user_id: CurrentUser, q: str | None = None, limit: int = 25) -> dict[str, Any]:
    try:
        files = await asyncio.to_thread(google_oauth.drive_list_files, user_id, account_id, q, limit)
    except google_oauth.GoogleOAuthError as exc:
        raise HTTPException(status_code=400, detail=str(exc)) from exc
    return {"files": files}


@router.get("/drive/accounts/{account_id}/files/{file_id}/read")
async def drive_read(account_id: str, file_id: str, user_id: CurrentUser) -> dict[str, Any]:
    try:
        return await asyncio.to_thread(google_oauth.drive_read_file, user_id, account_id, file_id)
    except google_oauth.GoogleOAuthError as exc:
        raise HTTPException(status_code=400, detail=str(exc)) from exc
