from __future__ import annotations

import json

import httpx
import pytest

from xone_agent.llm.base import Done, Message, TextDelta, ToolCall, ToolCallEvent, ToolSpec
from xone_agent.llm.gemini_provider import GeminiProvider
from xone_agent.llm.registry import create_provider, list_providers


def _sse(chunks: list[dict]) -> bytes:
    return "".join(f"data: {json.dumps(c)}\n\n" for c in chunks).encode("utf-8")


@pytest.mark.asyncio
async def test_gemini_registered_in_registry(monkeypatch):
    monkeypatch.setenv("XONE_GEMINI_API_KEY", "AIza-test")
    names = {p.name: p for p in list_providers()}
    assert "gemini" in names
    assert names["gemini"].implemented is True
    provider = create_provider("gemini")
    assert isinstance(provider, GeminiProvider)


def test_gemini_requires_api_key(monkeypatch):
    monkeypatch.setattr("xone_agent.llm.gemini_provider.get_api_key", lambda provider: None)
    with pytest.raises(RuntimeError):
        GeminiProvider()


@pytest.mark.asyncio
async def test_gemini_streams_text_and_done(monkeypatch):
    monkeypatch.setenv("XONE_GEMINI_API_KEY", "AIza-test")
    body = _sse(
        [
            {"candidates": [{"content": {"role": "model", "parts": [{"text": "Halo "}]}}]},
            {"candidates": [{"content": {"role": "model", "parts": [{"text": "Gemini!"}]}}]},
        ]
    )

    def handler(request: httpx.Request) -> httpx.Response:
        assert request.url.path == "/v1beta/models/gemini-2.0-flash:streamGenerateContent"
        assert request.url.params.get("alt") == "sse"
        assert request.headers["x-goog-api-key"] == "AIza-test"
        sent = json.loads(request.content.decode("utf-8"))
        assert sent["systemInstruction"] == {"parts": [{"text": "Be concise."}]}
        assert sent["contents"] == [{"role": "user", "parts": [{"text": "hi"}]}]
        return httpx.Response(200, content=body)

    provider = GeminiProvider(transport=httpx.MockTransport(handler))
    events = [
        e
        async for e in provider.stream_chat(
            [Message(role="user", content="hi")],
            [],
            system="Be concise.",
        )
    ]

    assert events == [TextDelta(text="Halo "), TextDelta(text="Gemini!"), Done(stop_reason="end_turn")]


@pytest.mark.asyncio
async def test_gemini_emits_tool_call_and_formats_tool_result(monkeypatch):
    monkeypatch.setenv("XONE_GEMINI_API_KEY", "AIza-test")
    body = _sse(
        [
            {
                "candidates": [
                    {
                        "content": {
                            "role": "model",
                            "parts": [
                                {"functionCall": {"name": "set_alarm", "args": {"time": "07:00"}}},
                            ],
                        }
                    }
                ]
            }
        ]
    )

    def handler(request: httpx.Request) -> httpx.Response:
        sent = json.loads(request.content.decode("utf-8"))
        # Ensure $schema / additionalProperties are stripped from tool parameters
        decl = sent["tools"][0]["functionDeclarations"][0]
        assert "$schema" not in decl["parameters"]
        assert "additionalProperties" not in decl["parameters"]
        # Ensure tool history round-trips as functionResponse
        assert sent["contents"][-1] == {
            "role": "user",
            "parts": [{"functionResponse": {"name": "set_alarm", "response": {"result": "ok"}}}],
        }
        return httpx.Response(200, content=body)

    tool_spec = ToolSpec(
        name="set_alarm",
        description="Set an alarm",
        parameters={
            "$schema": "https://json-schema.org/draft/2020-12/schema",
            "type": "object",
            "additionalProperties": False,
            "properties": {"time": {"type": "string"}},
        },
    )
    history = [
        Message(role="user", content="set alarm 7am"),
        Message(role="assistant", content="", tool_calls=[ToolCall(id="c1", name="set_alarm", arguments={"time": "07:00"})]),
        Message(role="tool", content="ok", tool_call_id="c1", tool_name="set_alarm"),
    ]
    provider = GeminiProvider(transport=httpx.MockTransport(handler))
    events = [e async for e in provider.stream_chat(history, [tool_spec])]

    assert len(events) == 2
    assert isinstance(events[0], ToolCallEvent)
    assert events[0].tool_call.name == "set_alarm"
    assert events[0].tool_call.arguments == {"time": "07:00"}
    assert events[1] == Done(stop_reason="tool_use")


@pytest.mark.asyncio
async def test_gemini_surfaces_http_error(monkeypatch):
    monkeypatch.setenv("XONE_GEMINI_API_KEY", "AIza-test")

    def handler(request: httpx.Request) -> httpx.Response:
        return httpx.Response(403, content=b'{"error": {"message": "API key not valid"}}')

    provider = GeminiProvider(transport=httpx.MockTransport(handler))
    events = [e async for e in provider.stream_chat([Message(role="user", content="hi")], [])]

    assert len(events) == 1
    assert isinstance(events[0], Done)
    assert events[0].stop_reason == "error"
    assert "403" in (events[0].error or "")
