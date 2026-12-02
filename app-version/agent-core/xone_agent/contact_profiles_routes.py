"""FastAPI routes for local Living Contact Profiles."""

from __future__ import annotations

from dataclasses import asdict

from fastapi import APIRouter, HTTPException, Query
from pydantic import BaseModel

from . import contact_profiles
from .identity import CurrentUser

router = APIRouter(prefix="/contacts/profiles", tags=["contact-profiles"])


class ContactProfileUpsertRequest(BaseModel):
    id: str | None = None
    display_name: str | None = None
    phone_number: str | None = None
    extra_phones: list[str] | None = None
    xone_username: str | None = None
    email: str | None = None
    emails: list[str] | None = None
    telegram: str | None = None
    city: str | None = None
    organization: str | None = None
    role: str | None = None
    language: str | None = None
    preferred_channel: str | None = None
    tags: list[str] | None = None
    fields: dict[str, str] | None = None
    notes: str | None = None
    last_topic: str | None = None
    record_interaction: bool = False


@router.get("")
async def list_contact_profiles(user_id: CurrentUser, q: str | None = Query(default=None)) -> dict:
    items = contact_profiles.list_profiles(user_id, query=q)
    return {"profiles": [asdict(p) for p in items]}


@router.post("")
async def upsert_contact_profile(req: ContactProfileUpsertRequest, user_id: CurrentUser) -> dict:
    payload = req.model_dump(exclude_none=True)
    profile = contact_profiles.upsert_profile(user_id, payload)
    return asdict(profile)


@router.delete("/{profile_id}")
async def delete_contact_profile(profile_id: str, user_id: CurrentUser) -> dict[str, bool]:
    if not contact_profiles.delete_profile(user_id, profile_id):
        raise HTTPException(status_code=404, detail="Contact profile not found")
    return {"deleted": True}
