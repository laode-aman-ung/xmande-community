"""Agent tools for Claude-style persistent memory and cross-thread conversation search."""

from __future__ import annotations

import json
from dataclasses import asdict
from typing import Any

from .. import memory
from .base import Tool


class RememberFactTool(Tool):
    name = "remember_fact"
    description = (
        "Save or update a persistent memory fact/convention for future sessions. "
        "Use scope='workspace' for project-specific conventions/architecture, or scope='global' "
        "for general non-workspace facts/preferences (auto picks workspace when inside one)."
    )
    parameters: dict[str, Any] = {
        "type": "object",
        "properties": {
            "topic": {"type": "string", "description": "Short topic key (e.g. 'build_command', 'coding_style')."},
            "content": {"type": "string", "description": "Concise fact or rule to remember."},
            "scope": {"type": "string", "enum": ["auto", "workspace", "global"]},
        },
        "required": ["topic", "content"],
    }

    def __init__(self, cwd: str | None = None) -> None:
        self._cwd = cwd

    async def run(self, topic: str, content: str, scope: str = "auto") -> str:
        entry = memory.save_memory(topic, content, scope=scope, cwd=self._cwd)
        return json.dumps(asdict(entry))


class RecallMemoriesTool(Tool):
    name = "recall_memories"
    description = "Search or list persistent memories saved across Global (Non-Workspace) and Workspace scopes."
    parameters: dict[str, Any] = {
        "type": "object",
        "properties": {
            "query": {"type": "string", "description": "Optional keyword filter."},
            "scope": {"type": "string", "enum": ["all", "workspace", "global"]},
        },
    }

    def __init__(self, cwd: str | None = None) -> None:
        self._cwd = cwd

    async def run(self, query: str | None = None, scope: str = "all") -> str:
        items = memory.list_memories(scope=scope, cwd=self._cwd, query=query)
        return json.dumps({"memories": [asdict(e) for e in items]})


class ForgetMemoryTool(Tool):
    name = "forget_memory"
    description = "Delete a persistent memory by its ID or topic name."
    parameters: dict[str, Any] = {
        "type": "object",
        "properties": {
            "topic_or_id": {"type": "string", "description": "Memory ID or topic name to remove."},
            "scope": {"type": "string", "enum": ["all", "workspace", "global"]},
        },
        "required": ["topic_or_id"],
    }

    def __init__(self, cwd: str | None = None) -> None:
        self._cwd = cwd

    async def run(self, topic_or_id: str, scope: str = "all") -> str:
        removed = memory.delete_memory(topic_or_id, scope=scope, cwd=self._cwd)
        return json.dumps({"removed": removed})


class SearchPastConversationsTool(Tool):
    name = "search_past_conversations"
    description = (
        "Search across past Assistant conversation threads (both Workspace and Non-Workspace) "
        "to recall previous discussions, decisions, or answers."
    )
    parameters: dict[str, Any] = {
        "type": "object",
        "properties": {
            "query": {"type": "string", "description": "Keyword or phrase to search in past threads."},
            "workspace_only": {
                "type": "boolean",
                "description": "If true, restrict search to the active workspace (default false: searches all).",
            },
        },
        "required": ["query"],
    }

    def __init__(self, user_id: int, cwd: str | None = None) -> None:
        self._user_id = user_id
        self._cwd = cwd

    async def run(self, query: str, workspace_only: bool = False) -> str:
        ws = self._cwd if workspace_only else None
        results = memory.search_past_threads(self._user_id, query, workspace_path=ws)
        return json.dumps({"threads": results})
