"""OpenAI provider — Chat Completions API called directly over HTTP."""

from __future__ import annotations

from collections.abc import AsyncIterator

import httpx

from ..config import get_api_key
from .base import AgentEvent, LLMProvider, Message, ProviderInfo, ToolSpec
from .openai_compat import stream_openai_chat

DEFAULT_OPENAI_BASE_URL = "https://api.openai.com/v1"
DEFAULT_OPENAI_MODEL = "gpt-4.1"


class OpenAIProvider(LLMProvider):
    """Cloud LLM provider backed by the OpenAI Chat Completions API."""

    info = ProviderInfo(
        name="openai",
        kind="cloud",
        requires_api_key=True,
        default_model=DEFAULT_OPENAI_MODEL,
        implemented=True,
    )

    def __init__(
        self,
        model: str | None = None,
        base_url: str | None = None,
        transport: httpx.AsyncBaseTransport | None = None,
    ) -> None:
        api_key = get_api_key("openai")
        if not api_key:
            raise RuntimeError("No OpenAI API key configured. Add one in XMANDE Settings first.")
        self._api_key = api_key
        self._model = model or self.info.default_model
        self._base_url = (base_url or DEFAULT_OPENAI_BASE_URL).rstrip("/")
        self._transport = transport

    async def stream_chat(
        self,
        messages: list[Message],
        tools: list[ToolSpec],
        system: str | None = None,
    ) -> AsyncIterator[AgentEvent]:
        async for event in stream_openai_chat(
            provider_label="OpenAI",
            call_id_prefix="openai_call",
            api_key=self._api_key,
            model=self._model,
            base_url=self._base_url,
            messages=messages,
            tools=tools,
            system=system,
            transport=self._transport,
        ):
            yield event
