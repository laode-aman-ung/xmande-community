from __future__ import annotations

import json

import httpx
import pytest

from xone_agent.llm.base import Done, Message, TextDelta, ToolCallEvent, ToolSpec
from xone_agent.llm.ollama_provider import OllamaProvider, _normalize_base_url, list_ollama_models
from xone_agent.llm.registry import create_provider, list_providers


def test_normalize_ollama_base_url():
    assert _normalize_base_url("0.0.0.0:11434") == "http://127.0.0.1:11434"
    assert _normalize_base_url("http://0.0.0.0:11434/") == "http://127.0.0.1:11434"
    assert _normalize_base_url("127.0.0.1:11434") == "http://127.0.0.1:11434"
    assert _normalize_base_url("https://my-ollama.local/") == "https://my-ollama.local"


@pytest.mark.asyncio
async def test_ollama_registered_in_registry():
    names = {p.name for p in list_providers()}
    assert "ollama" in names
    provider = create_provider("ollama")
    assert isinstance(provider, OllamaProvider)


@pytest.mark.asyncio
async def test_ollama_streams_text_and_done():
    lines = [
        json.dumps({"message": {"role": "assistant", "content": "Halo "}, "done": False}),
        json.dumps({"message": {"role": "assistant", "content": "dunia!"}, "done": False}),
        json.dumps({"message": {"role": "assistant", "content": ""}, "done": True}),
    ]
    body = ("\n".join(lines) + "\n").encode("utf-8")

    def handler(request: httpx.Request) -> httpx.Response:
        assert request.url.path == "/api/chat"
        return httpx.Response(200, content=body)

    provider = OllamaProvider(model="qwen2.5-coder:7b", transport=httpx.MockTransport(handler))
    events = [e async for e in provider.stream_chat([Message(role="user", content="hi")], [])]

    assert events == [
        TextDelta(text="Halo "),
        TextDelta(text="dunia!"),
        Done(stop_reason="end_turn"),
    ]


@pytest.mark.asyncio
async def test_ollama_handles_tool_calls():
    lines = [
        json.dumps(
            {
                "message": {
                    "role": "assistant",
                    "content": "",
                    "tool_calls": [
                        {"function": {"name": "set_alarm", "arguments": {"time": "07:00", "label": "Pagi"}}}
                    ],
                },
                "done": True,
            }
        )
    ]
    body = ("\n".join(lines) + "\n").encode("utf-8")

    def handler(request: httpx.Request) -> httpx.Response:
        return httpx.Response(200, content=body)

    tool_spec = ToolSpec(
        name="set_alarm",
        description="Set an alarm",
        parameters={"type": "object", "properties": {"time": {"type": "string"}}},
    )
    provider = OllamaProvider(model="qwen2.5-coder:7b", transport=httpx.MockTransport(handler))
    events = [e async for e in provider.stream_chat([Message(role="user", content="set alarm")], [tool_spec])]

    assert len(events) == 2
    assert isinstance(events[0], ToolCallEvent)
    assert events[0].tool_call.name == "set_alarm"
    assert events[0].tool_call.arguments == {"time": "07:00", "label": "Pagi"}
    assert events[1] == Done(stop_reason="tool_use")


@pytest.mark.asyncio
async def test_ollama_falls_back_when_model_does_not_support_tools():
    attempts = 0

    def handler(request: httpx.Request) -> httpx.Response:
        nonlocal attempts
        attempts += 1
        payload = json.loads(request.content.decode("utf-8"))
        if "tools" in payload:
            return httpx.Response(400, json={"error": "registry.ollama.ai/library/gemma3:4b does not support tools"})
        line = json.dumps({"message": {"role": "assistant", "content": "OK tanpa tools"}, "done": True})
        return httpx.Response(200, content=(line + "\n").encode("utf-8"))

    tool_spec = ToolSpec(name="bash", description="Run shell", parameters={"type": "object", "properties": {}})
    provider = OllamaProvider(model="gemma3:4b", transport=httpx.MockTransport(handler))
    events = [e async for e in provider.stream_chat([Message(role="user", content="hi")], [tool_spec])]

    assert attempts == 2
    assert events == [TextDelta(text="OK tanpa tools"), Done(stop_reason="end_turn")]


@pytest.mark.asyncio
async def test_ollama_retries_without_tools_on_empty_reply():
    attempts = 0

    def handler(request: httpx.Request) -> httpx.Response:
        nonlocal attempts
        attempts += 1
        payload = json.loads(request.content.decode("utf-8"))
        if "tools" in payload:
            # Simulates Ollama swallowing a malformed <tool_call> from a 3B model.
            line = json.dumps({"message": {"role": "assistant", "content": ""}, "done": True})
            return httpx.Response(200, content=(line + "\n").encode("utf-8"))
        line = json.dumps({"message": {"role": "assistant", "content": "Chat dengan siapa?"}, "done": True})
        return httpx.Response(200, content=(line + "\n").encode("utf-8"))

    tool_spec = ToolSpec(name="open_app", description="Open app", parameters={"type": "object", "properties": {}})
    provider = OllamaProvider(model="qwen2.5:3b", transport=httpx.MockTransport(handler))
    events = [e async for e in provider.stream_chat([Message(role="user", content="Periksa chat")], [tool_spec])]

    assert attempts == 2
    assert events == [TextDelta(text="Chat dengan siapa?"), Done(stop_reason="end_turn")]


@pytest.mark.asyncio
async def test_list_ollama_models():
    def handler(request: httpx.Request) -> httpx.Response:
        assert request.url.path == "/api/tags"
        return httpx.Response(200, json={"models": [{"name": "qwen2.5-coder:7b"}, {"name": "gemma3:4b"}]})

    models = await list_ollama_models(transport=httpx.MockTransport(handler))
    assert models == ["qwen2.5-coder:7b", "gemma3:4b"]
