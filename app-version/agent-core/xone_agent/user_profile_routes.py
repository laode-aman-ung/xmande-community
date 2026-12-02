"""FastAPI routes for the local dynamic User Profile."""

from __future__ import annotations

from dataclasses import asdict

from fastapi import APIRouter
from pydantic import BaseModel

from . import telegram_client, user_profile
from .identity import CurrentUser

router = APIRouter(prefix="/user-profile", tags=["user-profile"])


class UserProfileUpdateRequest(BaseModel):
    display_name: str | None = None
    phone_number: str | None = None
    email: str | None = None
    role: str | None = None
    organization: str | None = None
    city: str | None = None
    language: str | None = None
    preferences: list[str] | None = None
    fields: dict[str, str] | None = None
    notes: str | None = None
    notes_updated_by: str | None = None


async def _sync_from_telegram_if_needed(user_id: int, *, force: bool = False) -> user_profile.UserProfile:
    prof = user_profile.load_user_profile(user_id)
    if not telegram_client.is_logged_in(user_id=user_id):
        return prof
    if not force and prof.display_name and prof.phone_number:
        return prof
    try:
        tg = await telegram_client.fetch_my_profile(user_id=user_id)
    except Exception:  # noqa: BLE001
        return prof

    patch: dict = {}
    if tg.get("display_name") and (force or not prof.display_name):
        patch["display_name"] = tg["display_name"]
    if tg.get("phone_number") and (force or not prof.phone_number):
        patch["phone_number"] = tg["phone_number"]
    if tg.get("username") and (force or "telegram" not in prof.fields):
        patch["fields"] = {"telegram": tg["username"]}
    if tg.get("bio") and not prof.notes:
        patch["notes"] = tg["bio"]
    return user_profile.update_user_profile(user_id, patch) if patch else prof


@router.get("")
async def get_profile(user_id: CurrentUser) -> dict:
    return asdict(await _sync_from_telegram_if_needed(user_id, force=False))


@router.post("/sync-telegram")
async def sync_telegram_profile(user_id: CurrentUser) -> dict:
    return asdict(await _sync_from_telegram_if_needed(user_id, force=True))


@router.post("")
async def save_profile(req: UserProfileUpdateRequest, user_id: CurrentUser) -> dict:
    payload = req.model_dump(exclude_none=True)
    updated = user_profile.update_user_profile(user_id, payload)
    return asdict(updated)
