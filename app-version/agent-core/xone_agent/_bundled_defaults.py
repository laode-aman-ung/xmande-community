"""Build-time embedded defaults (populated only during PyInstaller packaging)."""

from __future__ import annotations


def get_default(key: str) -> str:
    """Return a build-embedded default value, or empty string in source/dev."""
    return ""
