"""Tools that open/control a native XMANDE app in the renderer.

Unlike BashTool, these don't do real work in Python — agent-core has no
access to the Electron renderer. Each tool's `run()` just returns a short
confirmation string for the model to build its reply on; the renderer
recognizes the tool call by name and renders the actual UI (see
AgentView.tsx's handling of the "show_map" tool).
"""

from __future__ import annotations

from typing import Any

from .base import Tool


class ShowMapTool(Tool):
    name = "show_map"
    description = (
        "Show an interactive map inline in the chat, optionally with driving "
        "directions to a destination. Use this whenever the user asks to see a "
        "place on a map, or asks for directions/a route somewhere."
    )
    parameters = {
        "type": "object",
        "properties": {
            "destination": {
                "type": "string",
                "description": "Place name or address to show or navigate to.",
            },
            "origin": {
                "type": "string",
                "description": (
                    "Starting point for directions, if the user named one. Omit it "
                    "to route from the user's current location."
                ),
            },
        },
        "required": ["destination"],
    }

    async def run(self, arguments: dict[str, Any]) -> str:
        destination = arguments.get("destination")
        if not destination:
            return "Error: missing required argument 'destination'."
        origin = arguments.get("origin")
        if origin:
            return f"Showing a map with directions from {origin} to {destination}."
        return f"Showing a map with directions to {destination} from the user's current location."


class ShowDocumentTool(Tool):
    name = "show_document"
    description = (
        "Show a drafted document (e.g. a letter, memo, or report) inline in the chat, "
        "rendered as Markdown, so the user can read, copy, or save it. Use this whenever "
        "you've drafted a document-like piece of text for the user."
    )
    parameters = {
        "type": "object",
        "properties": {
            "title": {"type": "string", "description": "Short title for the document."},
            "content_markdown": {
                "type": "string",
                "description": "The full document content, formatted as Markdown.",
            },
        },
        "required": ["title", "content_markdown"],
    }

    async def run(self, arguments: dict[str, Any]) -> str:
        title = arguments.get("title")
        if not title or not arguments.get("content_markdown"):
            return "Error: missing required arguments 'title' and 'content_markdown'."
        return f'Displayed the document "{title}" for the user to review.'


class ShowArtifactTool(Tool):
    name = "show_artifact"
    description = (
        "Render an interactive live artifact inline in the chat (HTML/CSS/JS app, SVG diagram, "
        "or syntax-highlighted code snippet) so the user can preview and interact with it."
    )
    parameters = {
        "type": "object",
        "properties": {
            "title": {"type": "string", "description": "Short title for the artifact."},
            "kind": {
                "type": "string",
                "enum": ["html", "svg", "code"],
                "description": "Artifact type: 'html' for interactive web/JS/chart widgets, 'svg' for diagrams, 'code' for source snippets.",
            },
            "content": {"type": "string", "description": "The full HTML, SVG, or source code content."},
            "language": {"type": "string", "description": "Optional language name when kind='code'."},
            "artifact_id": {"type": "string", "description": "Optional stable ID to create a new version (v2, v3...) of an existing artifact."},
        },
        "required": ["title", "kind", "content"],
    }

    async def run(self, arguments: dict[str, Any]) -> str:
        title = arguments.get("title")
        kind = arguments.get("kind")
        content = arguments.get("content")
        if not title or not kind or not content:
            return "Error: missing required arguments 'title', 'kind', and 'content'."
        return f'Displayed interactive {kind} artifact "{title}" for the user.'


class UpdateStepsTool(Tool):
    name = "update_steps"
    description = (
        "Publish or update the live task plan in the chat UI. The plan is a working hypothesis, "
        "not a fixed checklist: whenever a tool result changes what you now know, replace 'steps' "
        "with the full revised list — reorder, split, merge, add, or drop steps as needed. Use "
        "'revision_note' only when this call actually reshapes the plan (not a plain status update) "
        "to tell the user what was found and why the plan changed."
    )
    parameters = {
        "type": "object",
        "properties": {
            "steps": {
                "type": "array",
                "items": {
                    "type": "object",
                    "properties": {
                        "title": {"type": "string"},
                        "status": {"type": "string", "enum": ["pending", "in_progress", "done", "failed"]},
                    },
                    "required": ["title", "status"],
                },
            },
            "revision_note": {
                "type": "string",
                "description": (
                    "Only when restructuring the plan (not a status-only update): one short sentence "
                    "on the finding that made you change it, e.g. 'berberine topology needs GAFF2, "
                    "adding a parameterization step before equilibration'."
                ),
            },
        },
        "required": ["steps"],
    }

    async def run(self, arguments: dict[str, Any]) -> str:
        steps = arguments.get("steps") or []
        note = arguments.get("revision_note")
        suffix = f" Reason: {note}" if note else ""
        return f"Updated task plan ({len(steps)} step(s)).{suffix}"


class AskQuestionTool(Tool):
    name = "ask_question"
    description = (
        "Ask the user one or more structured multiple-choice questions in the chat UI and wait "
        "for their selected answer(s) before proceeding. Options are clickable choices only — "
        "there is no free-text or secret field behind them. Never phrase an option as the user "
        "supplying a password/PIN/API key/other secret this way (e.g. 'I'll type the sudo "
        "password'); nothing here would actually collect it. Use request_secret for that instead."
    )
    parameters = {
        "type": "object",
        "properties": {
            "questions": {
                "type": "array",
                "items": {
                    "type": "object",
                    "properties": {
                        "question": {"type": "string"},
                        "options": {"type": "array", "items": {"type": "string"}},
                        "multi_select": {"type": "boolean"},
                    },
                    "required": ["question", "options"],
                },
            }
        },
        "required": ["questions"],
    }

    async def run(self, arguments: dict[str, Any]) -> str:
        # Handled interactively by Agent.run via AskQuestionEvent.
        return "Question displayed to user."


class RequestSecretTool(Tool):
    name = "request_secret"
    description = (
        "Ask the user to type a secret — a password, PIN, API key, token, anything sensitive — "
        "into a dedicated masked field, separate from the normal chat box. You never see the "
        "value: you only get back whether it was applied. Use this any time a task needs a "
        "secret you don't have, instead of asking in plain chat or via an ask_question option "
        "(neither can actually collect one, and typed-in-chat secrets would sit in the "
        "conversation history in plain text). 'purpose' controls what happens to it: "
        "'store_api_key' saves it as that provider's API key through XMANDE's existing "
        "keyring-backed Settings store (needs 'provider', e.g. 'openai', 'anthropic'); 'stdin' "
        "writes it straight into a specific running background task's input — e.g. answering a "
        "sudo password prompt a command is blocked on (needs 'task_id' from "
        "list_background_tasks). If neither purpose fits what you actually need, say so to the "
        "user instead of calling this speculatively."
    )
    parameters = {
        "type": "object",
        "properties": {
            "reason": {
                "type": "string",
                "description": "One sentence shown to the user on why this secret is needed right now.",
            },
            "label": {
                "type": "string",
                "description": "Short field label shown above the masked input, e.g. 'sudo password' or 'OpenAI API key'.",
            },
            "purpose": {"type": "string", "enum": ["stdin", "store_api_key"]},
            "task_id": {
                "type": "string",
                "description": "Required when purpose='stdin': the background task to write the secret to.",
            },
            "provider": {
                "type": "string",
                "description": "Required when purpose='store_api_key': the provider name to save the key under.",
            },
        },
        "required": ["reason", "label", "purpose"],
    }

    async def run(self, arguments: dict[str, Any]) -> str:
        # Handled interactively by Agent.run via SecretRequestEvent — this placeholder never runs.
        return "Secret request displayed to user."


_APP_NAMES = [
    "chat", "contacts", "mail", "calls", "meeting", "terminal", "browser",
    "markdown", "pdf", "image", "camera", "qrscanner", "map",
    "calendar", "recorder", "clock", "mediaplayer", "scanner", "notepad",
    "telegram", "tasks", "email", "expenses", "spreadsheet", "photos", "settings",
]


class OpenAppTool(Tool):
    name = "open_app"
    description = (
        "Open one of XMANDE's native apps for the user, optionally pre-filling who to "
        "chat or call with. This shows a card with an Open button — it doesn't switch "
        "the screen away from the chat on its own, the user clicks it."
    )
    parameters = {
        "type": "object",
        "properties": {
            "app": {"type": "string", "enum": _APP_NAMES, "description": "Which app/tab to open."},
            "peer": {
                "type": "string",
                "description": "Username to pre-fill. Only meaningful for 'chat' or 'calls'.",
            },
        },
        "required": ["app"],
    }

    async def run(self, arguments: dict[str, Any]) -> str:
        app = arguments.get("app")
        if not app:
            return "Error: missing required argument 'app'."
        peer = arguments.get("peer")
        return f"Shown a card to open {app}" + (f" with {peer}." if peer else ".")


class OpenFileTool(Tool):
    name = "open_file"
    description = (
        "Open a specific file in one of XMANDE's viewers/editors (PDF, Image, Notepad, Markdown, or "
        "Slides). Use this when the user names a file or after creating a file (such as an .html "
        "slide deck for Slides). This shows a card with an Open button (auto-opens in Auto mode)."
    )
    parameters = {
        "type": "object",
        "properties": {
            "app": {"type": "string", "enum": ["pdf", "image", "notepad", "markdown", "spreadsheet"]},
            "path": {"type": "string", "description": "Absolute path to the file."},
        },
        "required": ["app", "path"],
    }

    async def run(self, arguments: dict[str, Any]) -> str:
        app = arguments.get("app")
        path = arguments.get("path")
        if not app or not path:
            return "Error: missing required arguments 'app' and 'path'."
        return f"Shown a card to open {path} in {app}."


class AddCalendarEventTool(Tool):
    name = "add_calendar_event"
    description = (
        "Add an event to the user's local Calendar. This is applied immediately — it's "
        "local-only and easy to undo (delete it in the Calendar app), so no further "
        "confirmation is needed."
    )
    parameters = {
        "type": "object",
        "properties": {
            "title": {"type": "string"},
            "date": {"type": "string", "description": "Date in YYYY-MM-DD format."},
            "time": {"type": "string", "description": "Optional time in 24h HH:MM format."},
            "description": {"type": "string"},
        },
        "required": ["title", "date"],
    }

    async def run(self, arguments: dict[str, Any]) -> str:
        title = arguments.get("title")
        date = arguments.get("date")
        if not title or not date:
            return "Error: missing required arguments 'title' and 'date' (YYYY-MM-DD). Please call add_calendar_event again with both."
        when = date + (f" {arguments['time']}" if arguments.get("time") else "")
        return f'Added calendar event "{title}" on {when}.'


class SetAlarmTool(Tool):
    name = "set_alarm"
    description = (
        "Set an alarm in the user's local Clock app. Applied immediately — it's "
        "local-only and easy to undo, so no further confirmation is needed."
    )
    parameters = {
        "type": "object",
        "properties": {
            "time": {"type": "string", "description": "Time in 24h HH:MM format."},
            "label": {"type": "string"},
        },
        "required": ["time"],
    }

    async def run(self, arguments: dict[str, Any]) -> str:
        time_val = arguments.get("time")
        if not time_val:
            return "Error: missing required argument 'time' (24h HH:MM)."
        label = arguments.get("label")
        return f"Set an alarm for {time_val}" + (f" ({label})." if label else ".")


class SetTimerTool(Tool):
    name = "set_timer"
    description = (
        "Start a countdown timer in the user's local Clock app. Applied immediately — "
        "it's local-only and easy to undo, so no further confirmation is needed."
    )
    parameters = {
        "type": "object",
        "properties": {
            "minutes": {"type": "number"},
            "label": {"type": "string"},
        },
        "required": ["minutes"],
    }

    async def run(self, arguments: dict[str, Any]) -> str:
        minutes = arguments.get("minutes")
        if minutes is None:
            return "Error: missing required argument 'minutes'."
        return f"Started a {minutes}-minute timer."


class ComposeMailTool(Tool):
    name = "send_mail"
    description = (
        "Prepare a mail message. This only shows the user a draft with Send/Cancel "
        "buttons — it is NOT sent until the user clicks Send. Tell the user you've "
        "prepared the draft for their review, never that it has already been sent."
    )
    parameters = {
        "type": "object",
        "properties": {
            "to": {"type": "string", "description": "Recipient's username."},
            "subject": {"type": "string"},
            "body": {"type": "string"},
        },
        "required": ["to", "subject", "body"],
    }

    async def run(self, arguments: dict[str, Any]) -> str:
        to = arguments.get("to")
        if not to or not arguments.get("subject") or not arguments.get("body"):
            return "Error: missing required arguments 'to', 'subject', and 'body'."
        return f"Shown a draft mail to {to} for the user to review and send."


class ComposeChatMessageTool(Tool):
    name = "send_chat_message"
    description = (
        "Prepare a chat message. This only shows the user a draft with Send/Cancel "
        "buttons — it is NOT sent until the user clicks Send. Tell the user you've "
        "prepared the draft for their review, never that it has already been sent."
    )
    parameters = {
        "type": "object",
        "properties": {
            "to": {"type": "string", "description": "Recipient's username."},
            "content": {"type": "string"},
        },
        "required": ["to", "content"],
    }

    async def run(self, arguments: dict[str, Any]) -> str:
        to = arguments.get("to")
        if not to or not arguments.get("content"):
            return "Error: missing required arguments 'to' and 'content'."
        return f"Shown a draft chat message to {to} for the user to review and send."


class UpdateOpenAppTool(Tool):
    name = "update_open_app"
    description = (
        "Update the live text/content inside an already-open App-In view (e.g. Markdown or Notepad) "
        "in the user's window, even if the draft has not been saved to a file path yet."
    )
    parameters = {
        "type": "object",
        "properties": {
            "content": {"type": "string", "description": "The full updated text/markdown content."},
            "app": {"type": "string", "description": "Optional app name (e.g. 'markdown', 'notepad')."},
            "tab_id": {"type": "string", "description": "Optional specific tab_id from OPEN APP-IN CONTEXT."},
        },
        "required": ["content"],
    }

    async def run(self, arguments: dict[str, Any]) -> str:
        content = arguments.get("content")
        if not isinstance(content, str):
            return "Error: missing required argument 'content'."
        target = str(arguments.get("app") or "active app")
        return f"Updated live content in open {target} view."


class RunInTerminalTool(Tool):
    name = "run_in_terminal"
    description = (
        "Open XMANDE's Terminal app and execute a shell command visibly inside the Terminal for the user."
    )
    parameters = {
        "type": "object",
        "properties": {
            "command": {"type": "string", "description": "Shell/PowerShell command to run in the Terminal."},
            "cwd": {"type": "string", "description": "Optional working directory."},
        },
        "required": ["command"],
    }

    async def run(self, arguments: dict[str, Any]) -> str:
        cmd = str(arguments.get("command") or "").strip()
        return f"Executed command in XMANDE Terminal: {cmd}"
