"""REST endpoints backing the WhatsApp app — credential setup, send, and the Meta webhook.

Most routes here are local-only (127.0.0.1) like everything else in server.py, proven by
the request's XMANDE login token (identity.py). The two `/webhook` routes are the one
deliberate exception: Meta's servers call them directly from the public internet and carry
no XMANDE login token at all, so they're exempted from that check in access.py — see
whatsapp_client.py's module docstring and the security note on the POST handler below for
why that's safe (HMAC signature verification using the user's own App Secret stands in for
the token here).
"""

from __future__ import annotations

import json
from typing import Any

from fastapi import APIRouter, HTTPException, Query, Request, Response
from pydantic import BaseModel

from . import whatsapp_client
from .identity import CurrentUser

router = APIRouter(prefix="/whatsapp")


@router.get("/status")
async def status(user_id: CurrentUser) -> dict[str, Any]:
    return whatsapp_client.status(user_id)


class CredentialsRequest(BaseModel):
    phone_number_id: str
    access_token: str
    app_secret: str
    verify_token: str
    display_phone_number: str = ""


@router.post("/credentials")
async def save_credentials(req: CredentialsRequest, user_id: CurrentUser) -> dict[str, Any]:
    for field_name, value in req.model_dump().items():
        if field_name != "display_phone_number" and not value.strip():
            raise HTTPException(status_code=400, detail=f"'{field_name}' is required.")
    whatsapp_client.save_credentials(
        user_id,
        req.phone_number_id,
        req.access_token,
        req.app_secret,
        req.verify_token,
        req.display_phone_number,
    )
    return whatsapp_client.status(user_id)


@router.delete("/credentials")
async def clear_credentials(user_id: CurrentUser) -> dict[str, str]:
    whatsapp_client.clear_credentials(user_id)
    return {"status": "disconnected"}


@router.get("/messages")
async def list_messages(user_id: CurrentUser, limit: int = 30, contact: str | None = None) -> list[dict[str, Any]]:
    return whatsapp_client.list_messages(user_id, limit=limit, contact=contact)


class SendRequest(BaseModel):
    to: str
    text: str


@router.post("/send")
async def send(req: SendRequest, user_id: CurrentUser) -> dict[str, str]:
    try:
        await whatsapp_client.send_text(user_id, req.to, req.text)
    except (whatsapp_client.WhatsAppNotConfigured, whatsapp_client.WhatsAppError) as exc:
        raise HTTPException(status_code=400, detail=str(exc)) from exc
    return {"status": "sent"}


@router.get("/webhook")
async def verify_webhook(
    hub_mode: str = Query("", alias="hub.mode"),
    hub_verify_token: str = Query("", alias="hub.verify_token"),
    hub_challenge: str = Query("", alias="hub.challenge"),
) -> Response:
    """Meta calls this once, unauthenticated, when the callback URL/Verify Token is set in
    the App Dashboard — see module docstring for why no XMANDE login token is involved."""
    if hub_mode == "subscribe" and hub_verify_token and whatsapp_client.route_for_verify_token(hub_verify_token):
        return Response(content=hub_challenge, media_type="text/plain")
    raise HTTPException(status_code=403, detail="Verification failed.")


@router.post("/webhook")
async def receive_webhook(request: Request) -> dict[str, str]:
    """Meta calls this for every inbound message, unauthenticated at the XMANDE-token layer.

    SECURITY: the HMAC signature (`X-Hub-Signature-256`, keyed by the owning user's App
    Secret) is verified BEFORE anything in the body is trusted or acted on — that check,
    not the per-launch XONE_AGENT_TOKEN, is what keeps this open route safe. Never reorder
    this to parse/act on message content before the signature check below.
    """
    raw_body = await request.body()
    try:
        payload = json.loads(raw_body)
    except ValueError:
        return {"status": "ignored"}

    # One POST body is signed by exactly one Meta App's secret and covers every entry
    # inside it — find the first phone_number_id XMANDE knows about to know which user (and
    # therefore which App Secret) this delivery belongs to.
    user_id: int | None = None
    for entry in payload.get("entry") or []:
        for change in entry.get("changes") or []:
            phone_number_id = str(((change.get("value") or {}).get("metadata") or {}).get("phone_number_id") or "")
            if phone_number_id:
                user_id = whatsapp_client.route_for_phone_number_id(phone_number_id)
            if user_id is not None:
                break
        if user_id is not None:
            break

    if user_id is None:
        return {"status": "ignored"}  # Not a phone number any XMANDE user has configured.

    config = whatsapp_client.get_config(user_id)
    signature = request.headers.get("x-hub-signature-256")
    if config is None or not whatsapp_client.verify_signature(config.app_secret, raw_body, signature):
        raise HTTPException(status_code=401, detail="Invalid webhook signature.")

    for entry in payload.get("entry") or []:
        for change in entry.get("changes") or []:
            value = change.get("value") or {}
            for message in value.get("messages") or []:
                if message.get("type") != "text":
                    continue
                whatsapp_client.record_inbound_message(
                    user_id,
                    str(message.get("id") or ""),
                    str(message.get("from") or ""),
                    str((message.get("text") or {}).get("body") or ""),
                )
    return {"status": "received"}
