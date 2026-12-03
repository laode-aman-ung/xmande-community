"""Tools that pull real context from xone_server (chat/mail) for the agent to use.

Unlike the UI-signal tools in ui_tools.py, these actually fetch data — they need
the user's own session token, the login token each /chat request
carries (verified in identity.py), since agent-core has no session of
its own with the social backend.
"""

from __future__ import annotations

import json
from dataclasses import asdict
from typing import Any

import httpx

from .. import contact_profiles
from ..identity import SERVER_BASE as _SERVER_BASE
from .base import Tool

_MAX_ITEMS = 30
_TIMEOUT_S = 10.0


class ReadConversationTool(Tool):
    name = "read_conversation"
    description = (
        "Read recent messages from XMANDE's Chat app (and Mail) with saved contacts. "
        "Pass 'contact' (display name or username) to read history with one specific person, "
        "or omit 'contact' to check the latest chat messages across all saved contacts "
        "(use this whenever the user says 'check chat', 'periksa chat', 'cek pesan', etc.). "
        "If a contact name is given and reports no match or several possible matches, "
        "stop and ask the user to clarify — never guess."
    )
    parameters = {
        "type": "object",
        "properties": {
            "contact": {
                "type": "string",
                "description": (
                    "Optional contact display name or username. Omit to check recent chats "
                    "across all saved contacts."
                ),
            },
        },
        "required": [],
    }

    def __init__(self, token: str, transport: httpx.AsyncBaseTransport | None = None) -> None:
        self._token = token
        self._transport = transport

    async def run(self, arguments: dict[str, Any]) -> str:
        raw_contact = arguments.get("contact")
        query = raw_contact.strip().lower() if isinstance(raw_contact, str) else ""
        headers = {"Authorization": f"Bearer {self._token}"}

        async with httpx.AsyncClient(
            base_url=_SERVER_BASE, timeout=_TIMEOUT_S, transport=self._transport
        ) as client:
            contacts_res = await client.get("/contacts", headers=headers)
            if contacts_res.status_code != 200:
                return "Could not read the contacts list (is the user logged in?)."
            contacts = contacts_res.json()

            if not query:
                if not contacts:
                    return "No saved contacts found in XMANDE Chat."
                all_msgs: list[tuple[str, str, dict[str, Any]]] = []
                for c in contacts:
                    uname = c["username"]
                    chat_res = await client.get(f"/chat/history/{uname}", headers=headers)
                    if chat_res.status_code != 200:
                        continue
                    for m in chat_res.json():
                        all_msgs.append((c["display_name"], uname, m))
                if not all_msgs:
                    names = ", ".join(c["display_name"] for c in contacts)
                    return f"No chat messages yet with any saved contact ({names})."
                all_msgs.sort(key=lambda item: item[2].get("created_at", ""))
                lines = ["Recent messages in XMANDE Chat (across all saved contacts):", ""]
                for display_name, uname, m in all_msgs[-_MAX_ITEMS:]:
                    lines.append(
                        f"[{m['created_at']}] ({display_name} / {uname}) {m['from']} -> {m['to']}: {m['content']}"
                    )
                return "\n".join(lines)

            matches = [
                c for c in contacts if query in c["display_name"].lower() or query in c["username"].lower()
            ]
            # An exact name/username match disambiguates even if other contacts
            # also happen to contain the query as a substring.
            exact = [c for c in matches if c["display_name"].lower() == query or c["username"].lower() == query]
            if len(exact) == 1:
                matches = exact

            if not matches:
                names = ", ".join(c["display_name"] for c in contacts) or "(no saved contacts)"
                return (
                    f"NOT FOUND: no saved contact matches '{arguments['contact']}'. "
                    f"Saved contacts: {names}. Ask the user to confirm the name, or tell them no "
                    "such contact is saved — do not guess or invent one."
                )

            if len(matches) > 1:
                options = ", ".join(f"{c['display_name']} ({c['username']})" for c in matches)
                return (
                    f"AMBIGUOUS: {len(matches)} saved contacts match '{arguments['contact']}': {options}. "
                    "Ask the user which one they mean before continuing — do not guess."
                )

            match = matches[0]
            username = match["username"]
            chat_res = await client.get(f"/chat/history/{username}", headers=headers)
            chat = chat_res.json() if chat_res.status_code == 200 else []

            inbox_res = await client.get("/mail/inbox", headers=headers)
            sent_res = await client.get("/mail/sent", headers=headers)
            inbox = inbox_res.json() if inbox_res.status_code == 200 else []
            sent = sent_res.json() if sent_res.status_code == 200 else []

        mail = sorted(
            (m for m in (*inbox, *sent) if m["sender"] == username or m["recipient"] == username),
            key=lambda m: m["created_at"],
        )

        lines = [f"Conversation history with {match['display_name']} ({username}):", ""]
        if not chat and not mail:
            lines.append("(no chat or mail history found with this contact)")
        if chat:
            lines.append("-- Chat --")
            lines.extend(f"[{m['created_at']}] {m['from']}: {m['content']}" for m in chat[-_MAX_ITEMS:])
        if mail:
            lines.append("")
            lines.append("-- Mail --")
            lines.extend(
                f"[{m['created_at']}] {m['sender']} -> {m['recipient']} | {m['subject']}: {m['body']}"
                for m in mail[-_MAX_ITEMS:]
            )

        return "\n".join(lines)


class AddContactTool(Tool):
    name = "add_contact"
    description = (
        "Stage adding a XMANDE user to the user's Contacts list by showing a confirmation card in the UI. "
        "Never adds a contact silently — the user reviews the phone number and display name and clicks Add Contact."
    )
    parameters = {
        "type": "object",
        "properties": {
            "phone_number": {
                "type": "string",
                "description": "Phone number of the XMANDE user to add.",
            },
            "display_name": {
                "type": "string",
                "description": "Optional display name for the contact.",
            },
        },
        "required": ["phone_number"],
    }

    async def run(self, phone_number: str, display_name: str | None = None) -> str:
        phone = phone_number.strip()
        name = (display_name or "").strip()
        label = f"{name} ({phone})" if name else phone
        return f"Contact confirmation card shown for {label}. Waiting for the user to click Add Contact."


class LookupContactProfileTool(Tool):
    name = "lookup_contact_profile"
    description = (
        "Search local Living Contact Profiles (multi-channel identities: email, Telegram, phone, XMANDE username, "
        "organization, role, preferred_channel, tags, notes, and last interaction topic)."
    )
    parameters = {
        "type": "object",
        "properties": {
            "query": {
                "type": "string",
                "description": "Optional name, email, phone, organization, or tag to search. Omit to list all.",
            },
        },
    }

    def __init__(self, user_id: int) -> None:
        self._user_id = user_id

    async def run(self, query: str | None = None) -> str:
        items = contact_profiles.list_profiles(self._user_id, query=query)
        return json.dumps({"profiles": [asdict(p) for p in items[:50]]})


class UpsertContactProfileTool(Tool):
    name = "upsert_contact_profile"
    description = (
        "Stage creating or updating a Living Contact Profile (email, Telegram, organization, role, "
        "preferred_channel, tags, notes, last_topic) by showing a confirmation card in the UI."
    )
    parameters = {
        "type": "object",
        "properties": {
            "display_name": {"type": "string", "description": "Contact name."},
            "phone_number": {"type": "string", "description": "Phone number."},
            "xone_username": {"type": "string", "description": "XMANDE username if known."},
            "email": {"type": "string", "description": "Email address."},
            "telegram": {"type": "string", "description": "Telegram handle or ID."},
            "organization": {"type": "string", "description": "Company/organization."},
            "role": {"type": "string", "description": "Job title or role."},
            "preferred_channel": {
                "type": "string",
                "enum": ["chat", "telegram", "email", "mail"],
                "description": "Preferred communication channel.",
            },
            "tags": {"type": "array", "items": {"type": "string"}, "description": "Tags/categories."},
            "fields": {
                "type": "object",
                "description": "Arbitrary dynamic key-value attributes learned over time (e.g. address, birthday, github, company_id).",
            },
            "notes": {"type": "string", "description": "Living notes/facts learned during interaction."},
            "last_topic": {"type": "string", "description": "Latest topic discussed."},
        },
        "required": ["display_name"],
    }

    async def run(self, **kwargs: Any) -> str:
        return json.dumps({"ui_action": "upsert_contact_profile", **kwargs})
