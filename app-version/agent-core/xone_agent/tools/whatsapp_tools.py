"""WhatsApp tools for the agent.

read_whatsapp does real work — it reads the inbound-message log whatsapp_routes.py's
webhook route fills in (see whatsapp_client.py). send_whatsapp_message is the risky one
and follows the same UI-signal pattern as send_mail/send_telegram_message: it only returns
a confirmation string, and the renderer shows an editable draft with Send/Cancel — the
actual send (a call to agent-core's own /whatsapp/send) only happens if the user clicks Send.
"""

from __future__ import annotations

from typing import Any

from .. import whatsapp_client
from .base import Tool

_MAX_ITEMS = 30


class ReadWhatsAppTool(Tool):
    name = "read_whatsapp"
    description = (
        "Read recent WhatsApp messages received via XMANDE's WhatsApp Business connector. Pass "
        "'contact' (a name from Contacts with a WhatsApp number, or a raw phone number) to "
        "filter to messages from just that one, or omit it to list everything recent. Use this "
        "whenever the user asks about their WhatsApp messages. If 'contact' matches no profile "
        "or several, stop and ask the user to clarify — never guess."
    )
    parameters = {
        "type": "object",
        "properties": {
            "contact": {"type": "string", "description": "Optional contact name or phone number to filter by."},
            "limit": {"type": "integer", "minimum": 1, "maximum": 50},
        },
        "required": [],
    }

    def __init__(self, user_id: int | None = None) -> None:
        self._user_id = user_id

    async def run(self, arguments: dict[str, Any]) -> str:
        raw_contact = arguments.get("contact")
        contact = raw_contact.strip() if isinstance(raw_contact, str) else None
        if contact:
            _number, candidates = whatsapp_client.resolve_contact(self._user_id, contact)
            if _number is None and candidates:
                options = ", ".join(candidates)
                return (
                    f"AMBIGUOUS: {len(candidates)} contacts with a WhatsApp number match '{contact}': "
                    f"{options}. Ask the user which one they mean before continuing — do not guess."
                )
        try:
            items = whatsapp_client.list_messages(
                self._user_id, limit=int(arguments.get("limit") or _MAX_ITEMS), contact=contact
            )
        except Exception as exc:  # noqa: BLE001
            return f"WhatsApp error: {exc}"
        if not items:
            return "No WhatsApp messages found."
        lines = ["Recent WhatsApp messages (newest first):", ""]
        for m in items:
            lines.append(f"[{m.get('from')}] {m.get('text')}")
        return "\n".join(lines)


class ComposeWhatsAppMessageTool(Tool):
    name = "send_whatsapp_message"
    description = (
        "Prepare a WhatsApp message to a contact (from Contacts, by name) or a phone number. "
        "This only shows the user an editable draft with Send/Cancel — it is NOT sent until "
        "they click Send, so never say it has been sent. WhatsApp only allows free-form text "
        "within 24 hours of the contact's last message; outside that window the send will fail "
        "and the user will see why."
    )
    parameters = {
        "type": "object",
        "properties": {
            "to": {"type": "string", "description": "Contact name or phone number to send to."},
            "content": {"type": "string"},
        },
        "required": ["to", "content"],
    }

    async def run(self, arguments: dict[str, Any]) -> str:
        to = arguments.get("to")
        if not to or not arguments.get("content"):
            return "Error: missing required arguments 'to' and 'content'."
        return f"Shown a draft WhatsApp message to {to} for the user to review and send."
