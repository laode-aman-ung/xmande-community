"""Mid-turn prompt injection.

Lets the desktop app drop a new user message into an already-running agent turn instead of
only queuing it for a brand new turn after the current one finishes. The agent loop (agent.py)
drains this between tool-execution rounds — after a long bash/tool call returns, right before
it calls the LLM again — so the model sees the follow-up as part of the live conversation and
can adapt its plan immediately, instead of the user waiting for the whole in-progress task to
reach a final reply first.

Keyed by the same `session_key` (`u<user_id>:<thread_id>`) the rest of agent-core uses, so one
thread's injected prompts never leak into another's.
"""

from __future__ import annotations

import threading

_LOCK = threading.Lock()
_PENDING: dict[str, list[str]] = {}


def enqueue(session_key: str, text: str) -> None:
    text = text.strip()
    if not session_key or not text:
        return
    with _LOCK:
        _PENDING.setdefault(session_key, []).append(text)


def drain(session_key: str) -> list[str]:
    """Pop and return every prompt queued for this session since the last drain, oldest first."""
    if not session_key:
        return []
    with _LOCK:
        items = _PENDING.pop(session_key, [])
    return items
