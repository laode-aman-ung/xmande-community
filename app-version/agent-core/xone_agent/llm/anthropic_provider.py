"""Anthropic (Claude) provider — the first concrete LLMProvider."""

from __future__ import annotations

from collections.abc import AsyncIterator
from typing import Any

import anthropic

from ..config import get_api_key
from .base import (
    AgentEvent,
    Done,
    LLMProvider,
    Message,
    ProviderInfo,
    TextDelta,
    ThinkingDelta,
    ToolCall,
    ToolCallEvent,
    ToolSpec,
    UsageEvent,
    friendly_provider_error,
)


class AnthropicProvider(LLMProvider):
    info = ProviderInfo(
        name="anthropic",
        kind="cloud",
        requires_api_key=True,
        default_model="claude-sonnet-4-5",
    )

    def __init__(self, model: str | None = None) -> None:
        api_key = get_api_key("anthropic")
        if not api_key:
            raise RuntimeError(
                "No Anthropic API key configured. Add one in XMANDE Settings first."
            )
        self._client = anthropic.AsyncAnthropic(api_key=api_key)
        self._model = model or self.info.default_model

    def _to_anthropic_messages(self, messages: list[Message]) -> list[dict[str, Any]]:
        out: list[dict[str, Any]] = []
        for m in messages:
            if m.role == "system":
                continue  # system prompt is passed separately
            if m.role == "tool":
                out.append(
                    {
                        "role": "user",
                        "content": [
                            {
                                "type": "tool_result",
                                "tool_use_id": m.tool_call_id,
                                "content": m.content,
                            }
                        ],
                    }
                )
            elif m.role == "assistant" and m.tool_calls:
                # Anthropic requires the tool_use blocks that led to a tool_result
                # to be replayed in the assistant turn that preceded it.
                blocks: list[dict[str, Any]] = []
                if m.content:
                    blocks.append({"type": "text", "text": m.content})
                for call in m.tool_calls:
                    blocks.append(
                        {"type": "tool_use", "id": call.id, "name": call.name, "input": call.arguments}
                    )
                out.append({"role": "assistant", "content": blocks})
            else:
                if m.images:
                    blocks: list[dict[str, Any]] = [
                        {
                            "type": "image",
                            "source": {
                                "type": "base64",
                                "media_type": img.mime_type or "image/png",
                                "data": img.data_base64,
                            },
                        }
                        for img in m.images
                    ]
                    if m.content:
                        blocks.append({"type": "text", "text": m.content})
                    out.append({"role": m.role, "content": blocks})
                else:
                    out.append({"role": m.role, "content": m.content})
        return out

    async def stream_chat(
        self,
        messages: list[Message],
        tools: list[ToolSpec],
        system: str | None = None,
    ) -> AsyncIterator[AgentEvent]:
        kwargs: dict[str, Any] = {
            "model": self._model,
            "max_tokens": 4096,
            "messages": self._to_anthropic_messages(messages),
        }
        if system:
            kwargs["system"] = system
        if tools:
            kwargs["tools"] = [
                {"name": t.name, "description": t.description, "input_schema": t.parameters}
                for t in tools
            ]

        try:
            async with self._client.messages.stream(**kwargs) as stream:
                async for event in stream:
                    if event.type == "content_block_delta":
                        if event.delta.type == "text_delta":
                            yield TextDelta(text=event.delta.text)
                        elif event.delta.type == "thinking_delta":
                            yield ThinkingDelta(text=getattr(event.delta, "thinking", ""))
                final = await stream.get_final_message()
        except Exception as exc:  # noqa: BLE001 - surface any provider error to the caller
            yield Done(stop_reason="error", error=friendly_provider_error("Anthropic", str(exc)))
            return

        usage = getattr(final, "usage", None)
        if usage is not None:
            yield UsageEvent(
                input_tokens=int(getattr(usage, "input_tokens", 0) or 0),
                output_tokens=int(getattr(usage, "output_tokens", 0) or 0),
            )

        for block in final.content:
            if block.type == "tool_use":
                yield ToolCallEvent(
                    tool_call=ToolCall(id=block.id, name=block.name, arguments=block.input)
                )

        yield Done(stop_reason="tool_use" if final.stop_reason == "tool_use" else "end_turn")
