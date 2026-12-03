"""Where agent-core keeps its own data files (tasks, downloaded speech models).

The desktop app passes XONE_DATA_DIR (its userData folder) so the installed app
and development share one location; without it, ~/.xone is used.
"""

from __future__ import annotations

import os
import re
from pathlib import Path

_SLUG_RE = re.compile(r"[^a-z0-9_-]+")


def slugify(raw: str, fallback: str = "item") -> str:
    """A filesystem/keyring-safe id from a human string (a name, an email address, ...).

    Lowercases, replaces anything but `[a-z0-9_-]` with `-`, strips edge dashes/underscores,
    and caps the length. Shared by every store that needs a stable per-item id — e.g.
    mcp_store's server ids, and per-account ids for email/Google accounts.
    """
    slug = _SLUG_RE.sub("-", raw.strip().lower()).strip("-_")
    return slug[:32] or fallback


def data_dir() -> Path:
    raw = os.environ.get("XONE_DATA_DIR")
    path = Path(raw) if raw else Path.home() / ".xone"
    path.mkdir(parents=True, exist_ok=True)
    return path


def user_scope(user_id: int | None) -> str:
    """The `u<id>` suffix that keeps one XMANDE user's data apart from another's.

    There's deliberately no shared fallback for a missing user: data saved under
    one would be visible to every XMANDE user on this machine.
    """
    if user_id is None:
        raise PermissionError("No XMANDE user — sign in first.")
    return f"u{int(user_id)}"


def read_dotenv_value(*keys: str) -> str | None:
    """Read an app-level credential from process env or a local .env file (dev/packaging).

    For identifiers the XMANDE app/developer owns, not per-end-user secrets — e.g. the
    Telegram api_id/api_hash or the Google OAuth Client ID, bundled once so end users never
    have to register their own app with Telegram or Google just to sign in.
    """
    for k in keys:
        val = os.environ.get(k)
        if val and val.strip():
            return val.strip()

    # Check app-version/agent-core/.env and repo-root .env
    here = Path(__file__).resolve()
    candidates = [here.parents[1] / ".env", here.parents[3] / ".env"]
    for env_path in candidates:
        if not env_path.is_file():
            continue
        try:
            for raw_line in env_path.read_text(encoding="utf-8").splitlines():
                line = raw_line.strip()
                if not line or line.startswith("#") or "=" not in line:
                    continue
                k, v = line.split("=", 1)
                k = k.strip()
                if k in keys:
                    v = v.strip().strip('"').strip("'")
                    if v:
                        return v
        except OSError:
            continue
    return None
