"""Shared streaming helper for OpenAI-compatible Chat Completions APIs."""

from __future__ import annotations

import json
from collections.abc import AsyncIterator
from dataclasses import dataclass
from typing import Any, Literal

import httpx

from ..config import get_api_key, get_base_url
from .base import (
    AgentEvent,
    Done,
    LLMProvider,
    Message,
    ProviderInfo,
    TextDelta,
    ToolCall,
    ToolCallEvent,
    ToolSpec,
    friendly_provider_error,
)


def to_openai_messages(messages: list[Message], system: str | None) -> list[dict[str, Any]]:
    """Convert internal Message list into OpenAI Chat Completions message dicts."""
    out: list[dict[str, Any]] = []
    if system:
        out.append({"role": "system", "content": system})
    for m in messages:
        if m.role == "system":
            out.append({"role": "system", "content": m.content})
        elif m.role == "tool":
            out.append({"role": "tool", "tool_call_id": m.tool_call_id, "content": m.content})
        elif m.role == "assistant" and m.tool_calls:
            out.append(
                {
                    "role": "assistant",
                    "content": m.content or None,
                    "tool_calls": [
                        {
                            "id": c.id,
                            "type": "function",
                            "function": {"name": c.name, "arguments": json.dumps(c.arguments)},
                        }
                        for c in m.tool_calls
                    ],
                }
            )
        else:
            if m.images:
                parts: list[dict[str, Any]] = []
                if m.content:
                    parts.append({"type": "text", "text": m.content})
                for img in m.images:
                    parts.append(
                        {
                            "type": "image_url",
                            "image_url": {"url": f"data:{img.mime_type or 'image/png'};base64,{img.data_base64}"},
                        }
                    )
                out.append({"role": m.role, "content": parts})
            else:
                out.append({"role": m.role, "content": m.content})
    return out


def to_openai_tools(tools: list[ToolSpec]) -> list[dict[str, Any]]:
    """Convert ToolSpec list into OpenAI function tool definitions."""
    return [
        {
            "type": "function",
            "function": {"name": t.name, "description": t.description, "parameters": t.parameters},
        }
        for t in tools
    ]


async def stream_openai_chat(
    *,
    provider_label: str,
    call_id_prefix: str,
    api_key: str | None,
    model: str,
    base_url: str,
    messages: list[Message],
    tools: list[ToolSpec],
    system: str | None = None,
    transport: httpx.AsyncBaseTransport | None = None,
) -> AsyncIterator[AgentEvent]:
    """Stream SSE chat completions from an OpenAI-compatible endpoint."""
    payload: dict[str, Any] = {
        "model": model,
        "messages": to_openai_messages(messages, system),
        "stream": True,
    }
    if tools:
        payload["tools"] = to_openai_tools(tools)

    headers: dict[str, str] = {}
    if api_key:
        headers["Authorization"] = f"Bearer {api_key}"

    # OpenAI-style streaming sends each tool call's arguments as incremental string
    # fragments (keyed by index) across many chunks — accumulate before parsing.
    tool_acc: dict[int, dict[str, Any]] = {}

    try:
        async with httpx.AsyncClient(
            base_url=base_url,
            timeout=httpx.Timeout(connect=10.0, read=300.0, write=30.0, pool=10.0),
            transport=transport,
        ) as client:
            async with client.stream(
                "POST",
                "/chat/completions",
                headers=headers,
                json=payload,
            ) as response:
                if response.status_code != 200:
                    body = (await response.aread()).decode(errors="replace")
                    detail = f"{provider_label} returned {response.status_code}: {body}"
                    yield Done(stop_reason="error", error=friendly_provider_error(provider_label, detail))
                    return

                async for raw_line in response.aiter_lines():
                    line = raw_line.strip()
                    if not line or not line.startswith("data:"):
                        continue
                    data = line[len("data:") :].strip()
                    if data == "[DONE]":
                        break
                    chunk = json.loads(data)
                    choices = chunk.get("choices") or []
                    if not choices:
                        continue
                    delta = choices[0].get("delta") or {}

                    content = delta.get("content")
                    if content:
                        yield TextDelta(text=content)

                    for tc in delta.get("tool_calls") or []:
                        idx = tc.get("index", 0)
                        entry = tool_acc.setdefault(idx, {"id": None, "name": None, "arguments": ""})
                        if tc.get("id"):
                            entry["id"] = tc["id"]
                        fn = tc.get("function") or {}
                        if fn.get("name"):
                            entry["name"] = fn["name"]
                        if fn.get("arguments"):
                            entry["arguments"] += fn["arguments"]
    except httpx.ConnectError:
        yield Done(stop_reason="error", error=f"Cannot connect to the {provider_label} API. Check your connection.")
        return
    except Exception as exc:  # noqa: BLE001
        yield Done(stop_reason="error", error=friendly_provider_error(provider_label, str(exc)))
        return

    for idx in sorted(tool_acc):
        entry = tool_acc[idx]
        if not entry["name"]:
            continue
        try:
            args = json.loads(entry["arguments"]) if entry["arguments"] else {}
        except json.JSONDecodeError:
            args = {}
        call_id = entry["id"] or f"{call_id_prefix}_{idx}"
        yield ToolCallEvent(tool_call=ToolCall(id=call_id, name=entry["name"], arguments=args))

    yield Done(stop_reason="tool_use" if tool_acc else "end_turn")


@dataclass(frozen=True)
class OpenAICompatPreset:
    """Configuration for a built-in OpenAI-compatible provider."""

    name: str
    label: str
    kind: Literal["cloud", "local"]
    base_url: str
    default_model: str
    requires_api_key: bool = True


OPENAI_COMPAT_PRESETS: tuple[OpenAICompatPreset, ...] = (
    OpenAICompatPreset("openrouter", "OpenRouter", "cloud", "https://openrouter.ai/api/v1", "anthropic/claude-sonnet-4"),
    OpenAICompatPreset("groq", "Groq", "cloud", "https://api.groq.com/openai/v1", "llama-3.3-70b-versatile"),
    OpenAICompatPreset("xai", "xAI (Grok)", "cloud", "https://api.x.ai/v1", "grok-3"),
    OpenAICompatPreset("mistral", "Mistral", "cloud", "https://api.mistral.ai/v1", "mistral-large-latest"),
    OpenAICompatPreset(
        "together",
        "Together AI",
        "cloud",
        "https://api.together.xyz/v1",
        "meta-llama/Llama-3.3-70B-Instruct-Turbo",
    ),
    OpenAICompatPreset(
        "fireworks",
        "Fireworks AI",
        "cloud",
        "https://api.fireworks.ai/inference/v1",
        "accounts/fireworks/models/llama-v3p3-70b-instruct",
    ),
    OpenAICompatPreset("cerebras", "Cerebras", "cloud", "https://api.cerebras.ai/v1", "llama-3.3-70b"),
    OpenAICompatPreset(
        "deepinfra",
        "DeepInfra",
        "cloud",
        "https://api.deepinfra.com/v1/openai",
        "meta-llama/Llama-3.3-70B-Instruct",
    ),
    OpenAICompatPreset("perplexity", "Perplexity", "cloud", "https://api.perplexity.ai", "sonar-pro"),
    OpenAICompatPreset("moonshot", "Moonshot AI (Kimi)", "cloud", "https://api.moonshot.cn/v1", "moonshot-v1-8k"),
    OpenAICompatPreset("zhipu", "Zhipu AI (GLM)", "cloud", "https://open.bigmodel.cn/api/paas/v4", "glm-4-plus"),
    OpenAICompatPreset("lmstudio", "LM Studio", "local", "http://127.0.0.1:1234/v1", "local-model", requires_api_key=False),
    OpenAICompatPreset(
        "custom",
        "Custom OpenAI-Compatible",
        "local",
        "http://127.0.0.1:8000/v1",
        "default",
        requires_api_key=False,
    ),
)


def make_openai_compat_provider(preset: OpenAICompatPreset) -> type[LLMProvider]:
    """Build an LLMProvider class for an OpenAI-compatible preset."""

    class _PresetProvider(LLMProvider):
        info = ProviderInfo(
            name=preset.name,
            kind=preset.kind,
            requires_api_key=preset.requires_api_key,
            default_model=preset.default_model,
            implemented=True,
        )

        def __init__(
            self,
            model: str | None = None,
            base_url: str | None = None,
            transport: httpx.AsyncBaseTransport | None = None,
        ) -> None:
            api_key = get_api_key(preset.name)
            if preset.requires_api_key and not api_key:
                raise RuntimeError(f"No {preset.label} API key configured. Add one in XMANDE Settings first.")
            self._api_key = api_key
            self._model = model or self.info.default_model
            self._base_url = (base_url or get_base_url(preset.name) or preset.base_url).rstrip("/")
            self._transport = transport

        async def stream_chat(
            self,
            messages: list[Message],
            tools: list[ToolSpec],
            system: str | None = None,
        ) -> AsyncIterator[AgentEvent]:
            async for event in stream_openai_chat(
                provider_label=preset.label,
                call_id_prefix=f"{preset.name}_call",
                api_key=self._api_key,
                model=self._model,
                base_url=self._base_url,
                messages=messages,
                tools=tools,
                system=system,
                transport=self._transport,
            ):
                yield event

    _PresetProvider.__name__ = f"{preset.name.title()}Provider"
    _PresetProvider.__qualname__ = _PresetProvider.__name__
    return _PresetProvider
