"""Subagent delegation tool: spawns an isolated child Agent for focused research or coding."""

from __future__ import annotations

import json
from typing import Any

from .. import background_tasks
from ..llm.base import Done, LLMProvider, TextDelta, ToolCallEvent
from .base import Tool

_SUBAGENT_SYSTEM_PROMPT = (
    "You are a focused XMANDE subagent delegated a specific task by the main assistant. "
    "Work autonomously using your tools, verify what you inspect or change, and return a "
    "concise, factual summary of your findings or changes (including exact file paths and test results)."
)


class InvokeSubagentTool(Tool):
    name = "invoke_subagent"
    description = (
        "Delegate a self-contained research, code inspection, or coding/testing subtask to an "
        "isolated subagent with a fresh context window, then receive its final report."
    )
    parameters = {
        "type": "object",
        "properties": {
            "role": {"type": "string", "description": "Short role title, e.g. 'Code Researcher' or 'Test Runner'."},
            "prompt": {"type": "string", "description": "Clear, self-contained task instructions and expected output."},
            "mode": {
                "type": "string",
                "enum": ["read_only", "coding"],
                "description": "Use 'read_only' for exploration/audits (default), or 'coding' to allow file edits.",
            },
            "background": {
                "type": "boolean",
                "description": "If true, launch the subagent in the background and return task_id immediately.",
            },
        },
        "required": ["role", "prompt"],
    }

    def __init__(self, provider: LLMProvider, tools: list[Tool], depth: int = 0, session_key: str = "") -> None:
        self._provider = provider
        self._all_tools = tools
        self._depth = depth
        self._session_key = session_key

    async def run(self, arguments: dict[str, Any]) -> str:
        if self._depth >= 1:
            return "Error: nested subagent delegation is disabled."

        role = str(arguments.get("role") or "Subagent").strip()
        prompt = str(arguments.get("prompt") or "").strip()
        mode = str(arguments.get("mode") or "read_only").strip()
        if not prompt:
            return "Error: missing required argument 'prompt'."

        from ..agent import Agent

        excluded = {"invoke_subagent", "send_mail", "send_chat_message", "send_telegram_message", "send_email"}
        if mode != "coding":
            excluded.update({"write_file", "edit_file"})

        # A subagent's events never reach the user, so it can't show an Allow card: tools that
        # need one (e.g. MCP connectors that act) stay with the main Assistant.
        child_tools = [
            t for t in self._all_tools if t.name not in excluded and not getattr(t, "requires_approval", False)
        ]

        async def _execute_subagent() -> str:
            child = Agent(
                provider=self._provider,
                tools=child_tools,
                system=f"{_SUBAGENT_SYSTEM_PROMPT}\nAssigned role: {role}\nMode: {mode}",
                max_tool_rounds=40,
            )
            chunks: list[str] = []
            tool_calls = 0
            stop_reason = "done"
            async for event in child.run([], prompt):
                if isinstance(event, TextDelta):
                    chunks.append(event.text)
                elif isinstance(event, ToolCallEvent):
                    tool_calls += 1
                elif isinstance(event, Done):
                    stop_reason = event.stop_reason
            result_text = "".join(chunks).strip() or "(Subagent produced no text output.)"
            return f"[Subagent '{role}' ({mode}, {tool_calls} tool calls, status={stop_reason})]\n{result_text}"

        if arguments.get("background"):
            bg = background_tasks.start_subagent_background(_execute_subagent, role=role, session_key=self._session_key)
            return json.dumps({"task_id": bg.task_id, "kind": "subagent", "role": role, "status": bg.status})

        return await _execute_subagent()
