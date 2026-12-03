"""Telegram tools for the agent.

Unlike the UI-signal tools in ui_tools.py, read_telegram does real work —
agent-core itself holds the logged-in Telethon session (see
telegram_client.py), so it can fetch real messages directly, no renderer
round-trip needed.

send_telegram_message is the risky one and follows the same UI-signal
pattern as send_mail/send_chat_message: it only returns a confirmation
string, and the renderer shows an editable draft with Send/Cancel — the
actual send (a call to agent-core's own /telegram/send) only happens if
the user clicks Send.
"""

from __future__ import annotations

from typing import Any

from .. import telegram_client
from .base import Tool

_MAX_ITEMS = 30


class ReadTelegramTool(Tool):
    name = "read_telegram"
    description = (
        "Read Telegram chats, groups, and channels (the user's real Telegram account, via "
        "XMANDE's Telegram integration). Pass 'chat' (a chat/group/channel name) to read recent "
        "messages there, or omit it to list recent dialogs with unread counts and last message. "
        "Use this whenever the user asks about their Telegram messages/chats/groups/channels. "
        "If 'chat' matches no dialog or several, stop and ask the user to clarify — never guess."
    )
    parameters = {
        "type": "object",
        "properties": {
            "chat": {
                "type": "string",
                "description": "Optional chat/group/channel name. Omit to list recent dialogs.",
            },
        },
        "required": [],
    }

    def __init__(self, user_id: int | None = None) -> None:
        self._user_id = user_id

    async def run(self, arguments: dict[str, Any]) -> str:
        raw_chat = arguments.get("chat")
        query = raw_chat.strip() if isinstance(raw_chat, str) else ""
        uid = self._user_id

        try:
            if not query:
                dialogs = await telegram_client.list_dialogs(user_id=uid)
                if not dialogs:
                    return "No Telegram dialogs found."
                lines = ["Recent Telegram dialogs:", ""]
                for d in dialogs[:_MAX_ITEMS]:
                    unread = f" ({d['unread_count']} unread)" if d["unread_count"] else ""
                    preview = f": {d['last_message']}" if d["last_message"] else ""
                    lines.append(f"[{d['kind']}] {d['name']}{unread}{preview}")
                return "\n".join(lines)

            matches = await telegram_client.find_dialog(query, user_id=uid)
            if not matches:
                return (
                    f"NOT FOUND: no Telegram chat/group/channel matches '{raw_chat}'. "
                    "Ask the user to confirm the name — do not guess or invent one."
                )
            if len(matches) > 1:
                options = ", ".join(f"{d['name']} ({d['kind']})" for d in matches)
                return (
                    f"AMBIGUOUS: {len(matches)} Telegram dialogs match '{raw_chat}': {options}. "
                    "Ask the user which one they mean before continuing — do not guess."
                )

            match = matches[0]
            messages = await telegram_client.fetch_messages(match["id"], user_id=uid)
            lines = [f"Telegram — {match['name']} ({match['kind']}):", ""]
            if not messages:
                lines.append("(no messages)")
            for m in messages[-_MAX_ITEMS:]:
                who = "me" if m["out"] else match["name"]
                lines.append(f"[{m['date']}] {who}: {m['text']}")
            return "\n".join(lines)
        except telegram_client.TelegramNotConfigured as exc:
            return f"Telegram isn't set up yet: {exc}"
        except telegram_client.TelegramNotLoggedIn as exc:
            return f"Telegram isn't logged in yet: {exc}"
        except Exception as exc:  # noqa: BLE001
            return f"Telegram error: {exc}"


class ComposeTelegramMessageTool(Tool):
    name = "send_telegram_message"
    description = (
        "Prepare a Telegram message. This only shows the user a draft with Send/Cancel "
        "buttons — it is NOT sent until the user clicks Send. Tell the user you've prepared "
        "the draft for their review, never that it has already been sent. If 'to' matches no "
        "dialog or several, use read_telegram first or ask the user to clarify."
    )
    parameters = {
        "type": "object",
        "properties": {
            "to": {"type": "string", "description": "Chat/group/channel name to send to."},
            "content": {"type": "string"},
        },
        "required": ["to", "content"],
    }

    async def run(self, arguments: dict[str, Any]) -> str:
        to = arguments.get("to")
        if not to or not arguments.get("content"):
            return "Error: missing required arguments 'to' and 'content'."
        return f"Shown a draft Telegram message to {to} for the user to review and send."
