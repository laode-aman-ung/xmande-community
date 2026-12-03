"""Local Living Contact Profiles: rich multi-channel contact memory per XMANDE user."""

from __future__ import annotations

import json
import threading
import time
import uuid
from dataclasses import asdict, dataclass, field
from pathlib import Path
from typing import Any

from .paths import data_dir, user_scope

_LOCK = threading.Lock()


@dataclass
class ContactProfile:
    id: str
    display_name: str
    phone_number: str = ""
    extra_phones: list[str] = field(default_factory=list)
    xone_username: str = ""
    email: str = ""
    emails: list[str] = field(default_factory=list)
    telegram: str = ""
    whatsapp: str = ""
    city: str = ""
    organization: str = ""
    role: str = ""
    language: str = ""
    preferred_channel: str = ""  # chat | telegram | whatsapp | email | mail | ""
    tags: list[str] = field(default_factory=list)
    fields: dict[str, str] = field(default_factory=dict)
    notes: str = ""
    last_topic: str = ""
    last_interaction_at: float | None = None
    updated_at: float = 0.0


def _store_path(user_id: int | None) -> Path:
    d = data_dir() / "contact_profiles"
    d.mkdir(parents=True, exist_ok=True)
    return d / f"{user_scope(user_id)}.json"


def _load_unlocked(user_id: int | None) -> list[ContactProfile]:
    path = _store_path(user_id)
    if not path.is_file():
        return []
    try:
        raw = json.loads(path.read_text(encoding="utf-8"))
        if not isinstance(raw, list):
            return []
        return [ContactProfile(**item) for item in raw if isinstance(item, dict) and item.get("id")]
    except (OSError, json.JSONDecodeError, TypeError):
        return []


def _save_unlocked(user_id: int | None, items: list[ContactProfile]) -> None:
    _store_path(user_id).write_text(json.dumps([asdict(p) for p in items], indent=2), encoding="utf-8")


def list_profiles(user_id: int | None, query: str | None = None) -> list[ContactProfile]:
    with _LOCK:
        items = _load_unlocked(user_id)
    q = (query or "").strip().lower()
    if q:
        items = [
            p
            for p in items
            if q in p.display_name.lower()
            or q in p.phone_number.lower()
            or q in p.xone_username.lower()
            or q in p.email.lower()
            or q in p.telegram.lower()
            or q in p.whatsapp.lower()
            or q in p.organization.lower()
            or q in p.role.lower()
            or any(q in t.lower() for t in p.tags)
            or any(q in k.lower() or q in v.lower() for k, v in p.fields.items())
        ]
    return sorted(items, key=lambda p: (p.last_interaction_at or 0.0, p.updated_at, p.display_name.lower()), reverse=True)


def get_profile(user_id: int | None, profile_id: str) -> ContactProfile | None:
    with _LOCK:
        for p in _load_unlocked(user_id):
            if p.id == profile_id:
                return p
    return None


def upsert_profile(user_id: int | None, payload: dict[str, Any]) -> ContactProfile:
    now = time.time()
    with _LOCK:
        items = _load_unlocked(user_id)
        pid = str(payload.get("id") or "").strip()
        phone = str(payload.get("phone_number") or "").strip()
        uname = str(payload.get("xone_username") or "").strip()
        email = str(payload.get("email") or "").strip()
        display_name = str(payload.get("display_name") or "").strip()

        target: ContactProfile | None = None
        for p in items:
            if pid and p.id == pid:
                target = p
                break
            if uname and p.xone_username and p.xone_username.lower() == uname.lower():
                target = p
                break
            if phone and p.phone_number and p.phone_number == phone:
                target = p
                break
            if email and p.email and p.email.lower() == email.lower():
                target = p
                break

        if target is None:
            target = ContactProfile(
                id=pid or f"cp-{uuid.uuid4().hex[:8]}",
                display_name=display_name or uname or email or phone or "Unnamed Contact",
            )
            items.append(target)

        for field_name in (
            "display_name",
            "phone_number",
            "xone_username",
            "email",
            "telegram",
            "whatsapp",
            "city",
            "organization",
            "role",
            "language",
            "preferred_channel",
            "notes",
            "last_topic",
        ):
            if field_name in payload and payload[field_name] is not None:
                val = str(payload[field_name]).strip()
                if val or field_name != "display_name":
                    setattr(target, field_name, val)

        if "extra_phones" in payload and isinstance(payload["extra_phones"], list):
            target.extra_phones = [str(p).strip() for p in payload["extra_phones"] if str(p).strip()]

        if "emails" in payload and isinstance(payload["emails"], list):
            target.emails = [str(e).strip() for e in payload["emails"] if str(e).strip()]
            if target.emails and not target.email:
                target.email = target.emails[0]

        if "tags" in payload and isinstance(payload["tags"], list):
            target.tags = [str(t).strip() for t in payload["tags"] if str(t).strip()]

        if "fields" in payload and isinstance(payload["fields"], dict):
            merged = dict(target.fields)
            for k, v in payload["fields"].items():
                key = str(k).strip()
                if not key:
                    continue
                val = "" if v is None else str(v).strip()
                if val:
                    merged[key] = val
                else:
                    merged.pop(key, None)
            target.fields = merged

        if payload.get("record_interaction"):
            target.last_interaction_at = now
        target.updated_at = now

        _save_unlocked(user_id, items)
        return target


def delete_profile(user_id: int | None, profile_id: str) -> bool:
    with _LOCK:
        items = _load_unlocked(user_id)
        kept = [p for p in items if p.id != profile_id]
        if len(kept) == len(items):
            return False
        _save_unlocked(user_id, kept)
        return True
