from __future__ import annotations

import json

import httpx
import pytest

from xone_agent.llm.base import Done, Message, TextDelta, ToolCallEvent, ToolSpec
from xone_agent.llm.deepseek_provider import DeepSeekProvider
from xone_agent.llm.registry import create_provider, list_providers


def _sse(chunks: list[dict]) -> bytes:
    body = "".join(f"data: {json.dumps(c)}\n\n" for c in chunks)
    return (body + "data: [DONE]\n\n").encode("utf-8")


@pytest.mark.asyncio
async def test_deepseek_registered_in_registry(monkeypatch):
    monkeypatch.setenv("XONE_DEEPSEEK_API_KEY", "sk-test")
    names = {p.name for p in list_providers()}
    assert "deepseek" in names
    provider = create_provider("deepseek")
    assert isinstance(provider, DeepSeekProvider)


def test_deepseek_requires_api_key(monkeypatch):
    # Patch the module's own reference, not just the env var fallback — on a
    # machine where a real key was saved via Settings, config.get_api_key()
    # would otherwise still find it in the OS keyring.
    monkeypatch.setattr("xone_agent.llm.deepseek_provider.get_api_key", lambda provider: None)
    with pytest.raises(RuntimeError):
        DeepSeekProvider()


@pytest.mark.asyncio
async def test_deepseek_streams_text_and_done(monkeypatch):
    monkeypatch.setenv("XONE_DEEPSEEK_API_KEY", "sk-test")
    body = _sse(
        [
            {"choices": [{"delta": {"role": "assistant", "content": "Halo "}}]},
            {"choices": [{"delta": {"content": "dunia!"}}]},
            {"choices": [{"delta": {}, "finish_reason": "stop"}]},
        ]
    )

    def handler(request: httpx.Request) -> httpx.Response:
        assert request.url.path == "/chat/completions"
        assert request.headers["authorization"] == "Bearer sk-test"
        return httpx.Response(200, content=body)

    provider = DeepSeekProvider(transport=httpx.MockTransport(handler))
    events = [e async for e in provider.stream_chat([Message(role="user", content="hi")], [])]

    assert events == [TextDelta(text="Halo "), TextDelta(text="dunia!"), Done(stop_reason="end_turn")]


@pytest.mark.asyncio
async def test_deepseek_accumulates_streamed_tool_call_arguments(monkeypatch):
    monkeypatch.setenv("XONE_DEEPSEEK_API_KEY", "sk-test")
    body = _sse(
        [
            {
                "choices": [
                    {
                        "delta": {
                            "tool_calls": [
                                {"index": 0, "id": "call_1", "type": "function", "function": {"name": "set_alarm", "arguments": ""}}
                            ]
                        }
                    }
                ]
            },
            {"choices": [{"delta": {"tool_calls": [{"index": 0, "function": {"arguments": '{"time"'}}]}}]},
            {"choices": [{"delta": {"tool_calls": [{"index": 0, "function": {"arguments": ':"07:00"}'}}]}}]},
            {"choices": [{"delta": {}, "finish_reason": "tool_calls"}]},
        ]
    )

    def handler(request: httpx.Request) -> httpx.Response:
        return httpx.Response(200, content=body)

    tool_spec = ToolSpec(
        name="set_alarm",
        description="Set an alarm",
        parameters={"type": "object", "properties": {"time": {"type": "string"}}},
    )
    provider = DeepSeekProvider(transport=httpx.MockTransport(handler))
    events = [e async for e in provider.stream_chat([Message(role="user", content="set alarm 7am")], [tool_spec])]

    assert len(events) == 2
    assert isinstance(events[0], ToolCallEvent)
    assert events[0].tool_call.id == "call_1"
    assert events[0].tool_call.name == "set_alarm"
    assert events[0].tool_call.arguments == {"time": "07:00"}
    assert events[1] == Done(stop_reason="tool_use")


@pytest.mark.asyncio
async def test_deepseek_surfaces_http_error(monkeypatch):
    monkeypatch.setenv("XONE_DEEPSEEK_API_KEY", "sk-test")

    def handler(request: httpx.Request) -> httpx.Response:
        return httpx.Response(401, content=b'{"error": {"message": "invalid api key"}}')

    provider = DeepSeekProvider(transport=httpx.MockTransport(handler))
    events = [e async for e in provider.stream_chat([Message(role="user", content="hi")], [])]

    assert len(events) == 1
    assert isinstance(events[0], Done)
    assert events[0].stop_reason == "error"
    assert "401" in (events[0].error or "")
