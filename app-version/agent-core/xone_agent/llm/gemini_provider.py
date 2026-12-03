"""Google Gemini provider — Generative Language REST API over HTTP/SSE."""

from __future__ import annotations

import json
from collections.abc import AsyncIterator
from typing import Any

import httpx

from ..config import get_api_key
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

DEFAULT_GEMINI_BASE_URL = "https://generativelanguage.googleapis.com/v1beta"
DEFAULT_GEMINI_MODEL = "gemini-2.0-flash"

_STRIPPED_SCHEMA_KEYS = {"$schema", "additionalProperties"}


def _sanitize_schema(node: Any) -> Any:
    """Strip JSON Schema keywords rejected by Gemini's functionDeclarations."""
    if isinstance(node, dict):
        return {k: _sanitize_schema(v) for k, v in node.items() if k not in _STRIPPED_SCHEMA_KEYS}
    if isinstance(node, list):
        return [_sanitize_schema(item) for item in node]
    return node


def _to_gemini_payload(
    messages: list[Message],
    tools: list[ToolSpec],
    system: str | None,
) -> dict[str, Any]:
    system_parts: list[dict[str, str]] = []
    if system:
        system_parts.append({"text": system})

    contents: list[dict[str, Any]] = []
    for m in messages:
        if m.role == "system":
            if m.content:
                system_parts.append({"text": m.content})
        elif m.role == "tool":
            contents.append(
                {
                    "role": "user",
                    "parts": [
                        {
                            "functionResponse": {
                                "name": m.tool_name or m.tool_call_id or "tool",
                                "response": {"result": m.content},
                            }
                        }
                    ],
                }
            )
        elif m.role == "assistant":
            parts: list[dict[str, Any]] = []
            if m.content:
                parts.append({"text": m.content})
            for c in m.tool_calls:
                parts.append({"functionCall": {"name": c.name, "args": c.arguments}})
            if parts:
                contents.append({"role": "model", "parts": parts})
        else:
            parts: list[dict[str, Any]] = []
            if m.content:
                parts.append({"text": m.content})
            for img in m.images:
                parts.append(
                    {"inlineData": {"mimeType": img.mime_type or "image/png", "data": img.data_base64}}
                )
            contents.append({"role": "user", "parts": parts or [{"text": ""}]})

    payload: dict[str, Any] = {"contents": contents}
    if system_parts:
        payload["systemInstruction"] = {"parts": system_parts}
    if tools:
        payload["tools"] = [
            {
                "functionDeclarations": [
                    {
                        "name": t.name,
                        "description": t.description,
                        "parameters": _sanitize_schema(t.parameters),
                    }
                    for t in tools
                ]
            }
        ]
    return payload


class GeminiProvider(LLMProvider):
    """Cloud LLM provider backed by Google's Gemini REST API."""

    info = ProviderInfo(
        name="gemini",
        kind="cloud",
        requires_api_key=True,
        default_model=DEFAULT_GEMINI_MODEL,
        implemented=True,
    )

    def __init__(
        self,
        model: str | None = None,
        base_url: str | None = None,
        transport: httpx.AsyncBaseTransport | None = None,
    ) -> None:
        api_key = get_api_key("gemini")
        if not api_key:
            raise RuntimeError("No Gemini API key configured. Add one in XMANDE Settings first.")
        self._api_key = api_key
        self._model = model or self.info.default_model
        self._base_url = (base_url or DEFAULT_GEMINI_BASE_URL).rstrip("/")
        self._transport = transport

    async def stream_chat(
        self,
        messages: list[Message],
        tools: list[ToolSpec],
        system: str | None = None,
    ) -> AsyncIterator[AgentEvent]:
        payload = _to_gemini_payload(messages, tools, system)
        saw_tool_call = False
        call_idx = 0

        try:
            async with httpx.AsyncClient(
                base_url=self._base_url,
                timeout=httpx.Timeout(connect=10.0, read=300.0, write=30.0, pool=10.0),
                transport=self._transport,
            ) as client:
                async with client.stream(
                    "POST",
                    f"/models/{self._model}:streamGenerateContent",
                    params={"alt": "sse"},
                    headers={"x-goog-api-key": self._api_key},
                    json=payload,
                ) as response:
                    if response.status_code != 200:
                        body = (await response.aread()).decode(errors="replace")
                        detail = f"Gemini returned {response.status_code}: {body}"
                        yield Done(stop_reason="error", error=friendly_provider_error("Gemini", detail))
                        return

                    async for raw_line in response.aiter_lines():
                        line = raw_line.strip()
                        if not line or not line.startswith("data:"):
                            continue
                        data = line[len("data:") :].strip()
                        if data == "[DONE]":
                            break
                        chunk = json.loads(data)
                        for cand in chunk.get("candidates") or []:
                            content = cand.get("content") or {}
                            for part in content.get("parts") or []:
                                text = part.get("text")
                                if text:
                                    yield TextDelta(text=text)
                                fc = part.get("functionCall")
                                if fc:
                                    saw_tool_call = True
                                    call_id = fc.get("id") or f"gemini_call_{call_idx}"
                                    call_idx += 1
                                    yield ToolCallEvent(
                                        tool_call=ToolCall(
                                            id=call_id,
                                            name=fc["name"],
                                            arguments=fc.get("args") or {},
                                        )
                                    )
        except httpx.ConnectError:
            yield Done(stop_reason="error", error="Cannot connect to the Gemini API. Check your connection.")
            return
        except Exception as exc:  # noqa: BLE001
            yield Done(stop_reason="error", error=friendly_provider_error("Gemini", str(exc)))
            return

        yield Done(stop_reason="tool_use" if saw_tool_call else "end_turn")
