from __future__ import annotations

from conftest import login_headers
from fastapi.testclient import TestClient

from xone_agent.server import app


def test_token_required_when_configured(monkeypatch, tmp_path):
    monkeypatch.setenv("XONE_AGENT_TOKEN", "s3cret")
    monkeypatch.setenv("XONE_DATA_DIR", str(tmp_path))
    client = TestClient(app)
    assert client.get("/health").status_code == 200
    assert client.get("/tasks").status_code == 401
    assert client.post("/exec", json={"command": "echo hi"}).status_code == 401
    assert client.get("/tasks", headers={"X-XONE-Token": "wrong"}).status_code == 401
    assert client.get("/tasks", headers={"X-XONE-Token": "s3cret", **login_headers(1)}).status_code == 200


def test_file_endpoint_accepts_query_token_only(monkeypatch, tmp_path):
    monkeypatch.setenv("XONE_AGENT_TOKEN", "s3cret")
    photo = tmp_path / "a.png"
    photo.write_bytes(b"png")
    client = TestClient(app)
    assert client.get("/fs/file", params={"path": str(photo)}).status_code == 401
    assert client.get("/fs/file", params={"path": str(photo), "token": "s3cret"}).content == b"png"
    # The query-string fallback is only for <img>/<video> sources, not other endpoints.
    assert client.get("/fs/read", params={"path": str(photo), "token": "s3cret"}).status_code == 401


def test_without_token_web_pages_are_refused(monkeypatch, tmp_path):
    monkeypatch.delenv("XONE_AGENT_TOKEN", raising=False)
    monkeypatch.setenv("XONE_DATA_DIR", str(tmp_path))
    client = TestClient(app)
    assert client.get("/tasks", headers=login_headers(1)).status_code == 200  # curl/tests: no Origin header
    assert client.get("/tasks", headers={"Origin": "https://evil.example"}).status_code == 403


def test_cors_only_allows_the_apps_own_origins(monkeypatch):
    monkeypatch.setenv("XONE_AGENT_TOKEN", "s3cret")
    client = TestClient(app)
    preflight = {"Access-Control-Request-Method": "POST", "Access-Control-Request-Headers": "x-xone-token"}
    ok = client.options("/exec", headers={"Origin": "http://localhost:5173", **preflight})
    assert ok.headers.get("access-control-allow-origin") == "http://localhost:5173"
    evil = client.options("/exec", headers={"Origin": "https://evil.example", **preflight})
    assert "access-control-allow-origin" not in evil.headers


def test_access_log_redacts_query_token():
    import logging

    from xone_agent.access import RedactTokenFilter

    record = logging.LogRecord("uvicorn.access", logging.INFO, "", 0, '%s - "%s %s HTTP/%s" %d', ("127.0.0.1:1", "GET", "/fs/file?path=C%3A%5Ca.png&token=s3cret", "1.1", 200), None)
    RedactTokenFilter().filter(record)
    assert "s3cret" not in record.getMessage() and "token=<redacted>" in record.getMessage()
