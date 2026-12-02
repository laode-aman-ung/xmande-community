"""XONE Pro managed AI gateway provider — streams via xone_server using the user's JWT."""

from __future__ import annotations

import os
from collections.abc import AsyncIterator

import httpx

from .base import AgentEvent, Done, LLMProvider, Message, ProviderInfo, ToolSpec
from .openai_compat import stream_openai_chat

DEFAULT_XONE_PRO_MODEL = "xone-pro-default"


class XoneProProvider(LLMProvider):
    info = ProviderInfo(
        name="xone_pro",
        kind="cloud",
        requires_api_key=False,
        default_model=DEFAULT_XONE_PRO_MODEL,
        implemented=True,
    )

    def __init__(
        self,
        model: str | None = None,
        base_url: str | None = None,
        auth_token: str | None = None,
        transport: httpx.AsyncBaseTransport | None = None,
    ) -> None:
        server_url = (base_url or os.environ.get("XONE_SERVER_URL") or "https://xone.ladeep.id").rstrip("/")
        self._model = model or self.info.default_model
        self._base_url = f"{server_url}/ai"
        self._auth_token = auth_token or ""
        self._transport = transport

    def set_auth_token(self, token: str) -> None:
        self._auth_token = token

    async def stream_chat(
        self,
        messages: list[Message],
        tools: list[ToolSpec],
        system: str | None = None,
    ) -> AsyncIterator[AgentEvent]:
        if not self._auth_token:
            yield Done(
                stop_reason="error",
                error="Sign in to your XONE Pro account first to use XONE Pro Managed AI.",
            )
            return
        async for event in stream_openai_chat(
            provider_label="XONE Pro",
            call_id_prefix="xone_pro_call",
            api_key=self._auth_token,
            model=self._model,
            base_url=self._base_url,
            messages=messages,
            tools=tools,
            system=system,
            transport=self._transport,
        ):
            yield event
