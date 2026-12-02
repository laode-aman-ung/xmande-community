"""Local Ollama LLM provider — talks directly to Ollama's HTTP API (no cloud calls)."""

from __future__ import annotations

import json
import os
from collections.abc import AsyncIterator
from typing import Any

import httpx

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

DEFAULT_OLLAMA_BASE_URL = "http://127.0.0.1:11434"
DEFAULT_OLLAMA_MODEL = "qwen2.5:3b"


def _normalize_base_url(raw: str) -> str:
    url = raw.strip().rstrip("/")
    if not url:
        return DEFAULT_OLLAMA_BASE_URL
    if "://" not in url:
        url = f"http://{url}"
    # OLLAMA_HOST is often set to 0.0.0.0:11434 for binding; clients on Windows
    # must connect to 127.0.0.1 instead of 0.0.0.0.
    url = url.replace("://0.0.0.0", "://127.0.0.1").replace("://[::]", "://127.0.0.1")
    return url


def get_ollama_base_url() -> str:
    raw = (
        os.environ.get("XONE_OLLAMA_BASE_URL")
        or os.environ.get("OLLAMA_HOST")
        or DEFAULT_OLLAMA_BASE_URL
    )
    return _normalize_base_url(raw)


async def list_ollama_models(
    base_url: str | None = None,
    transport: httpx.AsyncBaseTransport | None = None,
) -> list[str]:
    url = (base_url or get_ollama_base_url()).rstrip("/")
    async with httpx.AsyncClient(base_url=url, timeout=5.0, transport=transport) as client:
        res = await client.get("/api/tags")
        res.raise_for_status()
        data = res.json()
    return [m["name"] for m in data.get("models", []) if isinstance(m, dict) and "name" in m]


class OllamaProvider(LLMProvider):
    info = ProviderInfo(
        name="ollama",
        kind="local",
        requires_api_key=False,
        default_model=DEFAULT_OLLAMA_MODEL,
        implemented=True,
    )

    def __init__(
        self,
        model: str | None = None,
        base_url: str | None = None,
        transport: httpx.AsyncBaseTransport | None = None,
    ) -> None:
        self._model = model or self.info.default_model
        self._base_url = (base_url or get_ollama_base_url()).rstrip("/")
        self._transport = transport

    def _to_ollama_messages(self, messages: list[Message], system: str | None) -> list[dict[str, Any]]:
        out: list[dict[str, Any]] = []
        if system:
            out.append({"role": "system", "content": system})
        for m in messages:
            if m.role == "system":
                out.append({"role": "system", "content": m.content})
            elif m.role == "tool":
                out.append({"role": "tool", "content": m.content})
            elif m.role == "assistant" and m.tool_calls:
                out.append(
                    {
                        "role": "assistant",
                        "content": m.content or "",
                        "tool_calls": [
                            {"function": {"name": c.name, "arguments": c.arguments}}
                            for c in m.tool_calls
                        ],
                    }
                )
            else:
                msg_dict: dict[str, Any] = {"role": m.role, "content": m.content}
                if m.images:
                    msg_dict["images"] = [img.data_base64 for img in m.images]
                out.append(msg_dict)
        return out

    def _to_ollama_tools(self, tools: list[ToolSpec]) -> list[dict[str, Any]]:
        return [
            {
                "type": "function",
                "function": {
                    "name": t.name,
                    "description": t.description,
                    "parameters": t.parameters,
                },
            }
            for t in tools
        ]

    async def _stream_once(
        self,
        client: httpx.AsyncClient,
        payload: dict[str, Any],
    ) -> AsyncIterator[AgentEvent]:
        tool_calls: list[ToolCall] = []
        call_counter = 0

        async with client.stream("POST", "/api/chat", json=payload) as response:
            if response.status_code != 200:
                body = (await response.aread()).decode(errors="replace")
                raise httpx.HTTPStatusError(
                    f"Ollama returned {response.status_code}: {body}",
                    request=response.request,
                    response=response,
                )

            async for line in response.aiter_lines():
                if not line.strip():
                    continue
                chunk = json.loads(line)
                if chunk.get("error"):
                    yield Done(stop_reason="error", error=str(chunk["error"]))
                    return

                msg = chunk.get("message") or {}
                content = msg.get("content")
                if content:
                    yield TextDelta(text=content)

                for raw_call in msg.get("tool_calls") or []:
                    fn = raw_call.get("function") or {}
                    name = fn.get("name")
                    if not name:
                        continue
                    raw_args = fn.get("arguments", {})
                    if isinstance(raw_args, str):
                        try:
                            args = json.loads(raw_args)
                        except json.JSONDecodeError:
                            args = {}
                    elif isinstance(raw_args, dict):
                        args = raw_args
                    else:
                        args = {}
                    call_counter += 1
                    call_id = str(raw_call.get("id") or f"ollama_call_{call_counter}")
                    tool_calls.append(ToolCall(id=call_id, name=name, arguments=args))

        for tc in tool_calls:
            yield ToolCallEvent(tool_call=tc)

        yield Done(stop_reason="tool_use" if tool_calls else "end_turn")

    async def stream_chat(
        self,
        messages: list[Message],
        tools: list[ToolSpec],
        system: str | None = None,
    ) -> AsyncIterator[AgentEvent]:
        payload: dict[str, Any] = {
            "model": self._model,
            "messages": self._to_ollama_messages(messages, system),
            "stream": True,
        }
        if tools:
            payload["tools"] = self._to_ollama_tools(tools)

        try:
            async with httpx.AsyncClient(
                base_url=self._base_url,
                timeout=httpx.Timeout(connect=10.0, read=300.0, write=30.0, pool=10.0),
                transport=self._transport,
            ) as client:
                emitted_any = False
                needs_toolless_retry = False
                deferred_done: Done | None = None

                try:
                    async for event in self._stream_once(client, payload):
                        if isinstance(event, Done):
                            # Small local models sometimes emit a malformed <tool_call> that Ollama
                            # strips out, yielding empty content and zero tool_calls. Retry once
                            # without tools so the user gets a real reply instead of silence.
                            if (
                                not emitted_any
                                and event.stop_reason == "end_turn"
                                and "tools" in payload
                            ):
                                needs_toolless_retry = True
                            else:
                                deferred_done = event
                        else:
                            emitted_any = True
                            yield event
                except httpx.HTTPStatusError as exc:
                    # Some local models (e.g. gemma3) don't support tool schemas;
                    # retry once without tools so regular chat still works seamlessly.
                    if "tools" in payload and "does not support tools" in str(exc).lower():
                        needs_toolless_retry = True
                    else:
                        raise

                if needs_toolless_retry:
                    fallback_payload = {k: v for k, v in payload.items() if k != "tools"}
                    async for event in self._stream_once(client, fallback_payload):
                        yield event
                elif deferred_done is not None:
                    yield deferred_done
        except httpx.ConnectError:
            yield Done(
                stop_reason="error",
                error=f"Cannot connect to local Ollama at {self._base_url}. Make sure Ollama is running.",
            )
        except Exception as exc:  # noqa: BLE001
            yield Done(stop_reason="error", error=friendly_provider_error("Ollama", str(exc)))
