"""Dynamic User Profile: stores evolving user identity, preferences, and custom attributes locally."""

from __future__ import annotations

import json
import threading
import time
from dataclasses import asdict, dataclass, field
from pathlib import Path
from typing import Any

from .paths import data_dir, user_scope

_LOCK = threading.Lock()


@dataclass
class UserProfile:
    display_name: str = ""
    phone_number: str = ""
    email: str = ""
    role: str = ""
    organization: str = ""
    city: str = ""
    language: str = ""
    preferences: list[str] = field(default_factory=list)
    fields: dict[str, str] = field(default_factory=dict)
    notes: str = ""  # "Informasi lain": free text, by the user or kept up to date by the Assistant
    updated_at: float = 0.0
    notes_updated_at: float = 0.0
    notes_updated_by: str = ""  # "user" or "assistant"


def _store_path(user_id: int | None) -> Path:
    d = data_dir() / "user_profiles"
    d.mkdir(parents=True, exist_ok=True)
    return d / f"{user_scope(user_id)}.json"


def load_user_profile(user_id: int | None) -> UserProfile:
    path = _store_path(user_id)
    with _LOCK:
        if not path.is_file():
            return UserProfile()
        try:
            raw = json.loads(path.read_text(encoding="utf-8"))
            if not isinstance(raw, dict):
                return UserProfile()
            return UserProfile(**raw)
        except (OSError, json.JSONDecodeError, TypeError):
            return UserProfile()


def update_user_profile(user_id: int | None, payload: dict[str, Any]) -> UserProfile:
    path = _store_path(user_id)
    with _LOCK:
        if path.is_file():
            try:
                raw = json.loads(path.read_text(encoding="utf-8"))
                profile = UserProfile(**raw) if isinstance(raw, dict) else UserProfile()
            except (OSError, json.JSONDecodeError, TypeError):
                profile = UserProfile()
        else:
            profile = UserProfile()

        for field_name in (
            "display_name",
            "phone_number",
            "email",
            "role",
            "organization",
            "city",
            "language",
            "notes",
        ):
            if field_name in payload and payload[field_name] is not None:
                setattr(profile, field_name, str(payload[field_name]).strip())

        if "preferences" in payload and isinstance(payload["preferences"], list):
            profile.preferences = [str(p).strip() for p in payload["preferences"] if str(p).strip()]

        if "fields" in payload and isinstance(payload["fields"], dict):
            merged = dict(profile.fields)
            for k, v in payload["fields"].items():
                key = str(k).strip()
                if not key:
                    continue
                val = "" if v is None else str(v).strip()
                if val:
                    merged[key] = val
                else:
                    merged.pop(key, None)
            profile.fields = merged

        if "notes" in payload and payload["notes"] is not None:
            profile.notes_updated_at = time.time()
            profile.notes_updated_by = "assistant" if payload.get("notes_updated_by") == "assistant" else "user"

        profile.updated_at = time.time()
        path.write_text(json.dumps(asdict(profile), indent=2), encoding="utf-8")
        return profile


def format_user_profile_prompt_block(user_id: int | None) -> str:
    p = load_user_profile(user_id)
    lines: list[str] = []
    if p.display_name:
        lines.append(f"- Name: {p.display_name}")
    if p.role or p.organization:
        lines.append(f"- Role/Org: {' · '.join(x for x in (p.role, p.organization) if x)}")
    if p.city:
        lines.append(f"- City: {p.city}")
    if p.language:
        lines.append(f"- Preferred language/style: {p.language}")
    if p.phone_number:
        lines.append(f"- Phone: {p.phone_number}")
    if p.email:
        lines.append(f"- Email: {p.email}")
    if p.preferences:
        lines.append(f"- Preferences: {', '.join(p.preferences)}")
    if p.fields:
        kv = ", ".join(f"{k}={v}" for k, v in p.fields.items())
        lines.append(f"- Dynamic attributes: {kv}")
    if p.notes:
        lines.append(f"- Notes: {p.notes}")
    if not lines:
        return ""
    return "USER PROFILE & PREFERENCES (adapt to these and update via update_user_profile when new facts emerge):\n" + "\n".join(lines)
