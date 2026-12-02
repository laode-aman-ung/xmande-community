"""What saved devices (MQTT, serial) have in common: named commands and a risk level.

- "low": the Assistant may send the device's commands directly (a lamp, a fan);
- "ask": every command from the Assistant waits for the user's Allow click (pumps, locks,
  heaters, motors). The user's own buttons always send directly.
"""

from __future__ import annotations

import re
from typing import Any, Literal

Risk = Literal["low", "ask"]
MAX_PAYLOAD = 256
_SLUG = re.compile(r"[^a-z0-9_-]+")


def slug(raw: str) -> str:
    return _SLUG.sub("-", str(raw).strip().lower()).strip("-_")[:40]


def clean_commands(commands: dict[str, Any] | None) -> dict[str, str]:
    """{"On": "ON"} -> {"on": "ON"}; at least one command, payloads up to MAX_PAYLOAD chars."""
    clean: dict[str, str] = {}
    for key, payload in (commands or {}).items():
        k = slug(key)
        if not k:
            continue
        payload = str(payload)
        if len(payload) > MAX_PAYLOAD:
            raise ValueError(f"The payload for '{k}' is too long.")
        clean[k] = payload
    if not clean:
        raise ValueError("Add at least one command, e.g. on=ON.")
    return clean


def check_risk(risk: str) -> Risk:
    if risk not in ("low", "ask"):
        raise ValueError("Risk must be 'low' or 'ask'.")
    return risk  # type: ignore[return-value]


def check_name(name: str) -> str:
    name = str(name or "").strip()[:80]
    if not name:
        raise ValueError("A device needs a name.")
    return name


def find_by_ref(devices: list[Any], ref: str) -> Any | None:
    """By id, exact name, or a unique partial name (devices have .id and .name)."""
    want = str(ref or "").strip().lower()
    for d in devices:
        if d.id == slug(want) or d.name.lower() == want:
            return d
    partial = [d for d in devices if want and want in d.name.lower()]
    return partial[0] if len(partial) == 1 else None
