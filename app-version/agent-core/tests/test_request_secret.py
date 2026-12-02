"""request_secret: a secret the user types into a dedicated masked field must never end up in
the model's own context (the tool result / conversation history), only in whatever it's meant
to be applied to (a provider API key, or a specific background task's stdin)."""

from __future__ import annotations

import asyncio
import json
import sys
from collections.abc import AsyncIterator

import pytest

from xone_agent import approvals, background_tasks, config as config_module
from xone_agent.agent import Agent
from xone_agent.llm.base import (
    AgentEvent,
    Done,
    LLMProvider,
    ProviderInfo,
    SecretRequestEvent,
    ToolCall,
    ToolCallEvent,
)
from xone_agent.tools.bash_tool import BashTool
from xone_agent.tools.ui_tools import RequestSecretTool

SECRET_VALUE = "sk-super-secret-do-not-leak-123"


class _OneCallProvider(LLMProvider):
    """Calls a single given tool, then ends the turn on the next call."""

    info = ProviderInfo(name="fake", kind="local", requires_api_key=False, default_model="fake")

    def __init__(self, call: ToolCall) -> None:
        self._call = call
        self.calls = 0

    async def stream_chat(self, messages, tools, system=None) -> AsyncIterator[AgentEvent]:
        self.calls += 1
        if self.calls == 1:
            yield ToolCallEvent(tool_call=self._call)
            yield Done(stop_reason="tool_use")
        else:
            yield Done(stop_reason="end_turn")


@pytest.mark.asyncio
async def test_request_secret_declined_leaves_no_value_anywhere():
    call = ToolCall(
        id="s1",
        name="request_secret",
        arguments={"reason": "need it", "label": "a secret", "purpose": "store_api_key", "provider": "openai"},
    )
    provider = _OneCallProvider(call)
    agent = Agent(provider=provider, tools=[RequestSecretTool()], session_key="s-decline")

    events: list[AgentEvent] = []
    async for ev in agent.run([], "do the thing"):
        events.append(ev)
        if isinstance(ev, SecretRequestEvent):
            approvals.resolve_secret(ev.request_id, None)

    assert any(isinstance(e, SecretRequestEvent) for e in events)
    assert not any(SECRET_VALUE in json.dumps(e.__dict__, default=str) for e in events)


@pytest.mark.asyncio
async def test_request_secret_store_api_key_saves_it_without_leaking(monkeypatch):
    saved: dict[str, str] = {}
    monkeypatch.setattr(config_module, "set_api_key", lambda provider, key: saved.__setitem__(provider, key))

    call = ToolCall(
        id="s2",
        name="request_secret",
        arguments={"reason": "need an API key", "label": "OpenAI key", "purpose": "store_api_key", "provider": "openai"},
    )
    provider = _OneCallProvider(call)
    agent = Agent(provider=provider, tools=[RequestSecretTool()], session_key="s-store")

    events: list[AgentEvent] = []
    async for ev in agent.run([], "set up the API key"):
        events.append(ev)
        if isinstance(ev, SecretRequestEvent):
            approvals.resolve_secret(ev.request_id, SECRET_VALUE)

    # The secret actually got applied...
    assert saved["openai"] == SECRET_VALUE
    # ...but never shows up in any event or tool-result message the model can see.
    assert not any(SECRET_VALUE in json.dumps(e.__dict__, default=str) for e in events)


@pytest.mark.asyncio
async def test_request_secret_stdin_reaches_the_right_task_without_leaking(tmp_path):
    bash = BashTool(cwd=str(tmp_path), session_key="s-stdin")
    started = json.loads(
        await bash.run(
            {
                "command": f'"{sys.executable}" -c "print(input(), flush=True)"',
                "background": True,
                "timeout_s": 10,
            }
        )
    )
    task_id = started["task_id"]

    call = ToolCall(
        id="s3",
        name="request_secret",
        arguments={
            "reason": "the task is waiting on stdin",
            "label": "sudo password",
            "purpose": "stdin",
            "task_id": task_id,
        },
    )
    provider = _OneCallProvider(call)
    agent = Agent(provider=provider, tools=[RequestSecretTool()], session_key="s-stdin")

    events: list[AgentEvent] = []
    async for ev in agent.run([], "unblock the task"):
        events.append(ev)
        if isinstance(ev, SecretRequestEvent):
            approvals.resolve_secret(ev.request_id, SECRET_VALUE)

    for _ in range(50):
        tasks = background_tasks.list_tasks(session_key="s-stdin")
        task = next(t for t in tasks if t.task_id == task_id)
        if task.status != "running":
            break
        await asyncio.sleep(0.05)

    assert task.status == "completed"
    assert SECRET_VALUE in task.output  # the subprocess itself received it via its own stdin
    # ...but it's not sitting in the model-visible event stream.
    assert not any(SECRET_VALUE in json.dumps(e.__dict__, default=str) for e in events)


@pytest.mark.asyncio
async def test_request_secret_stdin_without_task_id_is_a_clean_error():
    call = ToolCall(
        id="s4",
        name="request_secret",
        arguments={"reason": "oops", "label": "something", "purpose": "stdin"},
    )
    provider = _OneCallProvider(call)
    agent = Agent(provider=provider, tools=[RequestSecretTool()], session_key="s-missing")

    events: list[AgentEvent] = []
    async for ev in agent.run([], "try it"):
        events.append(ev)
        if isinstance(ev, SecretRequestEvent):
            approvals.resolve_secret(ev.request_id, SECRET_VALUE)

    assert not any(SECRET_VALUE in json.dumps(e.__dict__, default=str) for e in events)
