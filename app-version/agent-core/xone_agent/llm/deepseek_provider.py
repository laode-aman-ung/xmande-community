"""DeepSeek provider — OpenAI-compatible Chat Completions API, called directly over HTTP
(no SDK dependency, same approach as the Ollama provider)."""

from __future__ import annotations

from collections.abc import AsyncIterator

import httpx

from ..config import get_api_key
from .base import AgentEvent, LLMProvider, Message, ProviderInfo, ToolSpec
from .openai_compat import stream_openai_chat

DEFAULT_DEEPSEEK_BASE_URL = "https://api.deepseek.com"
DEFAULT_DEEPSEEK_MODEL = "deepseek-chat"


class DeepSeekProvider(LLMProvider):
    info = ProviderInfo(
        name="deepseek",
        kind="cloud",
        requires_api_key=True,
        default_model=DEFAULT_DEEPSEEK_MODEL,
        implemented=True,
    )

    def __init__(
        self,
        model: str | None = None,
        base_url: str | None = None,
        transport: httpx.AsyncBaseTransport | None = None,
    ) -> None:
        api_key = get_api_key("deepseek")
        if not api_key:
            raise RuntimeError("No DeepSeek API key configured. Add one in XMANDE Settings first.")
        self._api_key = api_key
        self._model = model or self.info.default_model
        self._base_url = (base_url or DEFAULT_DEEPSEEK_BASE_URL).rstrip("/")
        self._transport = transport

    async def stream_chat(
        self,
        messages: list[Message],
        tools: list[ToolSpec],
        system: str | None = None,
    ) -> AsyncIterator[AgentEvent]:
        async for event in stream_openai_chat(
            provider_label="DeepSeek",
            call_id_prefix="deepseek_call",
            api_key=self._api_key,
            model=self._model,
            base_url=self._base_url,
            messages=messages,
            tools=tools,
            system=system,
            transport=self._transport,
        ):
            yield event
