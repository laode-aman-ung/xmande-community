from __future__ import annotations

import json
import sys

import pytest

from xone_agent.tools.app_verify_tools import (
    AppLogsTool,
    InspectGuiWindowTool,
    LaunchAppTool,
    StopAppTool,
    VerifyHttpEndpointTool,
    stop_all_managed_apps,
)


@pytest.fixture(autouse=True)
def _cleanup_apps():
    yield
    stop_all_managed_apps()


@pytest.mark.asyncio
async def test_launch_http_server_verify_and_stop(tmp_path):
    launch = LaunchAppTool(cwd=str(tmp_path))
    logs = AppLogsTool()
    verify = VerifyHttpEndpointTool()
    stop = StopAppTool()

    # Pick an ephemeral free port by binding socket briefly.
    import socket

    with socket.socket() as s:
        s.bind(("127.0.0.1", 0))
        port = s.getsockname()[1]

    script = tmp_path / "srv.py"
    script.write_text(
        f"import http.server, socketserver\n"
        f"class H(http.server.BaseHTTPRequestHandler):\n"
        f"    def do_GET(self):\n"
        f"        self.send_response(200)\n"
        f"        self.end_headers()\n"
        f"        self.wfile.write(b'hello-xone-verify')\n"
        f"    def log_message(self, *a): pass\n"
        f"print('SERVER_READY', flush=True)\n"
        f"socketserver.TCPServer(('127.0.0.1', {port}), H).serve_forever()\n",
        encoding="utf-8",
    )

    res_launch = json.loads(
        await launch.run({"command": f'"{sys.executable}" "{script}"', "port": port, "wait_seconds": 4.0})
    )
    app_id = res_launch["app_id"]
    assert res_launch["status"] == "running"
    assert res_launch["listening"] is True

    res_logs = json.loads(await logs.run({"app_id": app_id}))
    assert any("SERVER_READY" in line for line in res_logs["logs"])

    res_http = json.loads(
        await verify.run({"url": f"http://127.0.0.1:{port}/", "expected_status": 200, "contains": "hello-xone-verify"})
    )
    assert res_http["ok"] is True
    assert res_http["status_code"] == 200
    assert res_http["contains_matched"] is True

    res_stop = json.loads(await stop.run({"app_id": app_id}))
    assert res_stop["stopped"] is True


@pytest.mark.asyncio
async def test_launch_non_gui_crash_detection(tmp_path):
    launch = LaunchAppTool(cwd=str(tmp_path))
    res = json.loads(
        await launch.run({"command": f'"{sys.executable}" -c "import sys; print(\'boom\', file=sys.stderr); sys.exit(2)"', "wait_seconds": 2.0})
    )
    assert res["status"] == "exited"
    assert res["exit_code"] == 2
    assert any("boom" in line for line in res["logs"])


@pytest.mark.asyncio
async def test_inspect_gui_window_returns_structure():
    inspect = InspectGuiWindowTool()
    res = json.loads(await inspect.run({"window_title": "__NON_EXISTENT_WINDOW_XYZ__", "capture_screenshot": False}))
    assert res["windows"] == []
