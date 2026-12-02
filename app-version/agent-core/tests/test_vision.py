from __future__ import annotations

import base64

import pytest

from xone_agent.agent import Agent
from xone_agent.llm.anthropic_provider import AnthropicProvider
from xone_agent.llm.base import Done, ImageAttachment, LLMProvider, Message, TextDelta
from xone_agent.llm.gemini_provider import _to_gemini_payload
from xone_agent.llm.ollama_provider import OllamaProvider
from xone_agent.llm.openai_compat import to_openai_messages
from xone_agent.tools.document_tools import ViewImageTool

_TINY_PNG = base64.b64decode(
    "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII="
)


def test_multimodal_serialization_across_all_providers(monkeypatch):
    monkeypatch.setattr("xone_agent.llm.anthropic_provider.get_api_key", lambda _p: "sk-ant-test")
    img = ImageAttachment(data_base64="AAAA", mime_type="image/png", name="shot.png")
    msg = [Message(role="user", content="What is in this image?", images=[img])]

    ant = AnthropicProvider()._to_anthropic_messages(msg)
    assert ant[0]["content"][0]["type"] == "image"
    assert ant[0]["content"][0]["source"]["data"] == "AAAA"
    assert ant[0]["content"][1] == {"type": "text", "text": "What is in this image?"}

    oai = to_openai_messages(msg, system=None)
    assert oai[0]["content"][0] == {"type": "text", "text": "What is in this image?"}
    assert oai[0]["content"][1]["type"] == "image_url"
    assert oai[0]["content"][1]["image_url"]["url"] == "data:image/png;base64,AAAA"

    gem = _to_gemini_payload(msg, tools=[], system=None)
    assert gem["contents"][0]["parts"][0] == {"text": "What is in this image?"}
    assert gem["contents"][0]["parts"][1] == {"inlineData": {"mimeType": "image/png", "data": "AAAA"}}

    oll = OllamaProvider()._to_ollama_messages(msg, system=None)
    assert oll[0]["images"] == ["AAAA"]


class _FakeVisionProvider(LLMProvider):
    def __init__(self, fail_vision: bool = False) -> None:
        self.fail_vision = fail_vision
        self.seen_images: list[ImageAttachment] = []

    async def stream_chat(self, messages: list[Message], tools, system=None):
        self.seen_images = list(messages[-1].images)
        if self.fail_vision:
            yield Done(stop_reason="error", error="model does not support images")
            return
        yield TextDelta(text="A 1x1 black pixel diagram.")
        yield Done(stop_reason="end_turn")


@pytest.mark.asyncio
async def test_view_image_tool_and_agent_run(tmp_path):
    img_path = tmp_path / "ui.png"
    img_path.write_bytes(_TINY_PNG)

    provider = _FakeVisionProvider()
    tool = ViewImageTool(provider=provider, cwd=str(tmp_path))
    res = await tool.run({"path": "ui.png", "question": "Describe UI"})
    assert "A 1x1 black pixel diagram." in res
    assert len(provider.seen_images) == 1
    assert provider.seen_images[0].mime_type == "image/png"

    # Also verify Agent.run forwards pasted/attached images to the LLM provider.
    pasted = ImageAttachment(data_base64="BBBB", mime_type="image/jpeg", name="paste.jpg")
    agent = Agent(provider=provider, tools=[])
    events = [ev async for ev in agent.run([], "Check pasted image", images=[pasted])]
    assert any(isinstance(ev, TextDelta) for ev in events)
    assert provider.seen_images[0].data_base64 == "BBBB"

    # Fallback to OCR when vision model rejects images.
    fallback_provider = _FakeVisionProvider(fail_vision=True)
    fallback_tool = ViewImageTool(provider=fallback_provider, cwd=str(tmp_path))
    res_fb = await fallback_tool.run({"path": "ui.png"})
    assert "[OCR fallback for ui.png" in res_fb
