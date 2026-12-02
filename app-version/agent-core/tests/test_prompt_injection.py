"""Mid-turn prompt injection: a follow-up the user sends while a tool is still running must
join the live conversation between rounds, never spliced between a tool_use and its result."""

from __future__ import annotations

from collections.abc import AsyncIterator

import pytest

from xone_agent import pending_injections
from xone_agent.agent import Agent
from xone_agent.llm.base import (
    AgentEvent,
    Done,
    InjectedPromptEvent,
    LLMProvider,
    Message,
    ProviderInfo,
    TextDelta,
    ToolCall,
    ToolCallEvent,
)
from xone_agent.tools.base import Tool


class EchoTool(Tool):
    name = "echo"
    description = "Echoes back its input."
    parameters = {"type": "object", "properties": {"text": {"type": "string"}}, "required": ["text"]}

    async def run(self, arguments: dict) -> str:
        return f"echo: {arguments['text']}"


class _ToolThenFinishProvider(LLMProvider):
    """Calls one tool on the first turn, then gives a final answer on the second."""

    info = ProviderInfo(name="fake", kind="local", requires_api_key=False, default_model="fake")

    def __init__(self) -> None:
        self.calls = 0
        self.messages_per_call: list[list[Message]] = []

    async def stream_chat(self, messages, tools, system=None) -> AsyncIterator[AgentEvent]:
        self.calls += 1
        self.messages_per_call.append(list(messages))
        if self.calls == 1:
            yield ToolCallEvent(tool_call=ToolCall(id="call_1", name="echo", arguments={"text": "hi"}))
            yield Done(stop_reason="tool_use")
        else:
            yield TextDelta(text="done")
            yield Done(stop_reason="end_turn")


@pytest.mark.asyncio
async def test_injected_prompt_joins_live_context_between_tool_rounds():
    provider = _ToolThenFinishProvider()
    agent = Agent(provider=provider, tools=[EchoTool()], session_key="s-inject")

    # Stands in for a concurrent POST /chat/inject arriving while the first tool round
    # (echo, in reality a long bash/mdrun call) is still in flight.
    pending_injections.enqueue("s-inject", "actually also check the other file")

    events = [ev async for ev in agent.run([], "Look at this file")]

    assert any(
        isinstance(e, InjectedPromptEvent) and e.content == "actually also check the other file"
        for e in events
    )
    assert provider.calls == 2

    second_call_messages = provider.messages_per_call[1]
    tool_result_idx = next(i for i, m in enumerate(second_call_messages) if m.role == "tool")
    injected_idx = next(
        i
        for i, m in enumerate(second_call_messages)
        if m.role == "user" and m.content == "actually also check the other file"
    )
    # Must land after this round's tool_result — never between a tool_use and its result,
    # which some providers (Anthropic) require to be strictly adjacent.
    assert injected_idx > tool_result_idx


class _FinishThenInjectProvider(LLMProvider):
    info = ProviderInfo(name="fake2", kind="local", requires_api_key=False, default_model="fake")

    def __init__(self) -> None:
        self.calls = 0

    async def stream_chat(self, messages, tools, system=None) -> AsyncIterator[AgentEvent]:
        self.calls += 1
        if self.calls == 1:
            yield TextDelta(text="Thinking...")
            yield Done(stop_reason="end_turn")
        else:
            yield TextDelta(text="Handled the follow-up too.")
            yield Done(stop_reason="end_turn")


@pytest.mark.asyncio
async def test_injected_prompt_with_no_pending_tool_calls_keeps_the_turn_going():
    provider = _FinishThenInjectProvider()
    agent = Agent(provider=provider, tools=[], session_key="s-inject-2")
    pending_injections.enqueue("s-inject-2", "one more thing")

    events = [ev async for ev in agent.run([], "First ask")]

    assert provider.calls == 2
    assert any(isinstance(e, InjectedPromptEvent) for e in events)


@pytest.mark.asyncio
async def test_no_pending_injection_is_a_no_op():
    provider = _FinishThenInjectProvider()
    agent = Agent(provider=provider, tools=[], session_key="s-inject-empty")

    events = [ev async for ev in agent.run([], "First ask")]

    assert provider.calls == 1
    assert not any(isinstance(e, InjectedPromptEvent) for e in events)
