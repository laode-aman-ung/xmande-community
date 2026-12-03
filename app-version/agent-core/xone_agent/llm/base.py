"""Provider-agnostic types for the agent loop.

Every LLM provider (cloud API or local) implements `LLMProvider.stream_chat`,
yielding a stream of `AgentEvent`s. This is the one seam the rest of the
agent core depends on, so adding a new provider never touches agent.py.
"""

from __future__ import annotations

from abc import ABC, abstractmethod
from collections.abc import AsyncIterator
from dataclasses import dataclass, field
from typing import Any, Literal

Role = Literal["system", "user", "assistant", "tool"]


@dataclass
class ToolSpec:
    name: str
    description: str
    parameters: dict[str, Any]


@dataclass
class ToolCall:
    id: str
    name: str
    arguments: dict[str, Any]


@dataclass
class ImageAttachment:
    data_base64: str
    mime_type: str = "image/png"
    name: str = ""


@dataclass
class Message:
    role: Role
    content: str
    tool_call_id: str | None = None
    tool_name: str | None = None
    tool_calls: list[ToolCall] = field(default_factory=list)
    images: list[ImageAttachment] = field(default_factory=list)


@dataclass
class TextDelta:
    text: str


@dataclass
class ThinkingDelta:
    text: str


@dataclass
class ToolCallEvent:
    tool_call: ToolCall


@dataclass
class ToolProgressEvent:
    tool_call_id: str
    tool_name: str
    chunk: str


@dataclass
class ToolResultEvent:
    tool_call_id: str
    tool_name: str
    result: str


@dataclass
class ApprovalRequestEvent:
    approval_id: str
    tool_name: str
    arguments: dict[str, Any]


@dataclass
class AskQuestionEvent:
    question_id: str
    questions: list[dict[str, Any]]


@dataclass
class FileDiffEvent:
    checkpoint_id: str
    path: str
    diff: str


@dataclass
class SecretRequestEvent:
    """Asks the user to type a secret into a dedicated masked field — never the normal chat
    box, and never echoed back in any event or tool result. 'purpose' tells the UI/backend what
    happens to it once submitted (see RequestSecretTool): 'store_api_key' saves it as a provider
    API key via the existing keyring-backed Settings store; 'stdin' writes it to a specific
    running background task's process input (e.g. a sudo prompt) and nothing else ever sees it."""

    request_id: str
    label: str
    reason: str
    purpose: str


@dataclass
class UsageEvent:
    input_tokens: int = 0
    output_tokens: int = 0
    context_chars: int = 0


@dataclass
class BackgroundTaskEvent:
    task_id: str
    kind: str
    label: str
    status: str
    exit_code: int | None = None
    output_snippet: str = ""


@dataclass
class Done:
    stop_reason: Literal["end_turn", "tool_use", "error"]
    error: str | None = None
    unverified: bool = False
    verification_warning: str | None = None


@dataclass
class InjectedPromptEvent:
    """A follow-up message the user sent while this turn was still running a tool, picked up
    between tool-execution rounds and added to the live conversation so the model can adapt its
    plan without waiting for the current turn to finish first."""

    content: str


AgentEvent = (
    TextDelta
    | ThinkingDelta
    | ToolCallEvent
    | ToolProgressEvent
    | ToolResultEvent
    | ApprovalRequestEvent
    | AskQuestionEvent
    | SecretRequestEvent
    | FileDiffEvent
    | UsageEvent
    | BackgroundTaskEvent
    | InjectedPromptEvent
    | Done
)


_QUOTA_ERROR_SIGNALS = (
    "insufficient_quota",
    "exceeded your current quota",
    "exceeded_quota",
    "quota",
    "credit balance",
    "insufficient credit",
    "billing",
    "rate_limit",
    "rate limit",
    "429",
    "payment required",
    "402",
)


def friendly_provider_error(provider_label: str, detail: str) -> str:
    """Flag a quota/billing/rate-limit failure plainly instead of surfacing just the raw
    SDK/HTTP error text, which otherwise reads like a broken connection rather than what it
    actually is: the API key is out of credits, over its rate limit, or unpaid.
    """
    low = detail.lower()
    if any(sig in low for sig in _QUOTA_ERROR_SIGNALS):
        return (
            f"{provider_label} rejected the request: your API key is likely out of credits/quota "
            f"or rate-limited. Check your {provider_label} billing/usage page, or switch provider "
            f"in XMANDE Settings. (detail: {detail})"
        )
    return detail


@dataclass
class ProviderInfo:
    name: str
    kind: Literal["cloud", "local"]
    requires_api_key: bool
    default_model: str
    implemented: bool = True


class LLMProvider(ABC):
    """One LLM backend, cloud API-based or locally hosted."""

    info: ProviderInfo

    @abstractmethod
    async def stream_chat(
        self,
        messages: list[Message],
        tools: list[ToolSpec],
        system: str | None = None,
    ) -> AsyncIterator[AgentEvent]:
        """Stream the model's reply. Must terminate with exactly one Done event."""
        raise NotImplementedError
