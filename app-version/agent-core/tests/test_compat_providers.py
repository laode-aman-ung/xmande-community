from __future__ import annotations

import json

import httpx
import pytest

from xone_agent.llm.base import Done, Message, TextDelta
from xone_agent.llm.openai_compat import OPENAI_COMPAT_PRESETS
from xone_agent.llm.registry import create_provider, list_providers


def _sse(chunks: list[dict]) -> bytes:
    body = "".join(f"data: {json.dumps(c)}\n\n" for c in chunks)
    return (body + "data: [DONE]\n\n").encode("utf-8")


def test_all_opencode_style_presets_registered():
    names = {p.name for p in list_providers()}
    expected = {
        "ollama",
        "anthropic",
        "deepseek",
        "openai",
        "gemini",
        *{preset.name for preset in OPENAI_COMPAT_PRESETS},
    }
    assert expected.issubset(names)


@pytest.mark.parametrize("provider_name", ["openrouter", "groq", "xai", "mistral", "together", "fireworks", "cerebras", "deepinfra", "perplexity", "moonshot", "zhipu"])
def test_cloud_preset_requires_api_key(monkeypatch, provider_name):
    monkeypatch.setattr("xone_agent.llm.openai_compat.get_api_key", lambda _p: None)
    with pytest.raises(RuntimeError):
        create_provider(provider_name)


@pytest.mark.asyncio
async def test_lmstudio_works_without_api_key(monkeypatch):
    monkeypatch.setattr("xone_agent.llm.openai_compat.get_api_key", lambda _p: None)
    provider = create_provider("lmstudio", model="qwen2.5-coder-7b")
    body = _sse([{"choices": [{"delta": {"content": "Local OK"}}]}])

    def handler(request: httpx.Request) -> httpx.Response:
        assert "authorization" not in request.headers
        assert request.url.path == "/v1/chat/completions"
        sent = json.loads(request.content.decode("utf-8"))
        assert sent["model"] == "qwen2.5-coder-7b"
        return httpx.Response(200, content=body)

    provider._transport = httpx.MockTransport(handler)  # type: ignore[attr-defined]
    events = [e async for e in provider.stream_chat([Message(role="user", content="hi")], [])]
    assert events == [TextDelta(text="Local OK"), Done(stop_reason="end_turn")]


@pytest.mark.asyncio
async def test_custom_provider_uses_env_base_url_and_optional_key(monkeypatch):
    monkeypatch.setenv("XONE_CUSTOM_BASE_URL", "https://my-gateway.example.com/v1")
    monkeypatch.setenv("XONE_CUSTOM_API_KEY", "sk-custom")
    provider = create_provider("custom", model="my-model")
    body = _sse([{"choices": [{"delta": {"content": "Custom OK"}}]}])

    def handler(request: httpx.Request) -> httpx.Response:
        assert str(request.url) == "https://my-gateway.example.com/v1/chat/completions"
        assert request.headers["authorization"] == "Bearer sk-custom"
        return httpx.Response(200, content=body)

    provider._transport = httpx.MockTransport(handler)  # type: ignore[attr-defined]
    events = [e async for e in provider.stream_chat([Message(role="user", content="hi")], [])]
    assert events == [TextDelta(text="Custom OK"), Done(stop_reason="end_turn")]
