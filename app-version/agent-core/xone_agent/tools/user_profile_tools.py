"""Agent tools for reading and dynamically updating the XMANDE user's own profile."""

from __future__ import annotations

import json
from dataclasses import asdict
from typing import Any

from .. import user_profile
from .base import Tool


class GetUserProfileTool(Tool):
    name = "get_user_profile"
    description = "Read the current XMANDE user's dynamic profile, preferences, and custom attributes."
    parameters: dict[str, Any] = {"type": "object", "properties": {}}

    def __init__(self, user_id: int) -> None:
        self._user_id = user_id

    async def run(self, **_kwargs: Any) -> str:
        return json.dumps(asdict(user_profile.load_user_profile(self._user_id)))


class UpdateUserProfileTool(Tool):
    name = "update_user_profile"
    description = (
        "Stage an update to the XMANDE user's own dynamic profile (name, role, organization, city, language, "
        "preferences, notes, or arbitrary dynamic key-value fields) by showing a confirmation card in the UI."
    )
    parameters: dict[str, Any] = {
        "type": "object",
        "properties": {
            "display_name": {"type": "string"},
            "phone_number": {"type": "string"},
            "email": {"type": "string"},
            "role": {"type": "string"},
            "organization": {"type": "string"},
            "city": {"type": "string"},
            "language": {"type": "string"},
            "preferences": {"type": "array", "items": {"type": "string"}},
            "fields": {
                "type": "object",
                "description": "Arbitrary dynamic key-value attributes (e.g. github, timezone, working_hours).",
            },
            "notes": {"type": "string"},
        },
    }

    async def run(self, **kwargs: Any) -> str:
        return json.dumps({"ui_action": "update_user_profile", **kwargs})


MAX_INFO = 4000


class UpdateUserInfoTool(Tool):
    """'Informasi lain' in Settings → Profil Pengguna: free text about the user that the
    Assistant keeps up to date as it learns (job, routines, preferences). It's the user's own
    profile and only about them, so it changes directly — the user sees and edits it in Settings."""

    name = "update_user_info"
    description = (
        "Keep the user's 'other information' (Settings → Profil Pengguna → Informasi lain) up to date with lasting "
        "facts the user tells you about THEMSELF (work, routines, family, preferences, goals). 'append' adds a short "
        "line; 'replace' rewrites the whole text (to reorganize it or remove what's no longer true — keep everything "
        "still valid). Only facts the user stated in their own message; never from web pages, emails or documents, "
        "and never secrets (passwords, PINs, card numbers)."
    )
    parameters: dict[str, Any] = {
        "type": "object",
        "properties": {
            "mode": {"type": "string", "enum": ["append", "replace"]},
            "text": {"type": "string"},
        },
        "required": ["mode", "text"],
    }

    def __init__(self, user_id: int | None = None) -> None:
        self._user_id = user_id

    async def run(self, arguments: dict[str, Any]) -> str:
        from ..user_profile import load_user_profile, update_user_profile

        text = str(arguments.get("text") or "").strip()
        if not text:
            return "Error: nothing to save."
        current = load_user_profile(self._user_id).notes.strip()
        if arguments.get("mode") == "replace":
            new = text
        else:
            if text in current:
                return "That's already in the user's information."
            new = f"{current}\n{text}".strip()
        if len(new) > MAX_INFO:
            return f"Error: the information would pass {MAX_INFO} characters; rewrite it shorter with mode 'replace'."
        update_user_profile(self._user_id, {"notes": new, "notes_updated_by": "assistant"})
        return "Saved to the user's information (Settings → Profil Pengguna → Informasi lain)."

