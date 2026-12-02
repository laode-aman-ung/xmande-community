from __future__ import annotations

import httpx
import pytest

from xone_agent import identity


def login_headers(user_id: int) -> dict[str, str]:
    """Headers a signed-in XONE user's request carries (see the fake_xone_server fixture)."""
    return {"Authorization": f"Bearer login-u{user_id}"}


@pytest.fixture(autouse=True)
def fake_xone_server(monkeypatch):
    """Stands in for xone_server's GET /auth/me: `login-u<id>` tokens belong to user <id>;
    anything else is rejected, like a forged or expired token would be."""
    calls: list[str] = []

    def handler(request: httpx.Request) -> httpx.Response:
        token = request.headers.get("authorization", "").removeprefix("Bearer ")
        calls.append(token)
        if request.url.path == "/auth/me" and token.startswith("login-u"):
            return httpx.Response(200, json={"user_id": int(token.removeprefix("login-u")), "username": "t"})
        return httpx.Response(401, json={"detail": "Invalid token"})

    monkeypatch.setattr(identity, "_transport", httpx.MockTransport(handler))
    monkeypatch.setattr(identity, "_cache", {})
    return calls
