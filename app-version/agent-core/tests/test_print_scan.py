from __future__ import annotations

import sys

import pytest
from conftest import login_headers
from fastapi.testclient import TestClient

from xone_agent import actuator_log, devices
from xone_agent.tools.device_tools import ScanFromDeviceTool


@pytest.fixture(autouse=True)
def data_dir(monkeypatch, tmp_path):
    monkeypatch.setenv("XONE_DATA_DIR", str(tmp_path))
    monkeypatch.delenv("XONE_AGENT_TOKEN", raising=False)
    return tmp_path


def test_scans_are_kept_per_user(data_dir):
    a, b = devices.scans_dir(1), devices.scans_dir(2)
    assert a != b and a.parent == b.parent == data_dir / "scans"
    with pytest.raises(PermissionError):
        devices.scans_dir(None)


@pytest.mark.skipif(sys.platform != "win32", reason="printing goes through the Windows spooler")
def test_only_documents_and_images_can_be_printed(tmp_path):
    for name in ("evil.bat", "run.ps1", "link.lnk", "app.exe", "noext"):
        f = tmp_path / name
        f.write_text("x", encoding="utf-8")
        with pytest.raises(ValueError, match="only prints documents and images"):
            devices.print_file_sync(str(f))
    with pytest.raises(FileNotFoundError):
        devices.print_file_sync(str(tmp_path / "missing.pdf"))


async def test_assistant_scans_land_in_its_users_folder_and_are_logged(monkeypatch, data_dir):
    seen: list = []

    async def fake_scan(user_id, device_id=None):
        seen.append(user_id)
        out = devices.scans_dir(user_id) / "scan_1.png"
        out.write_bytes(b"png")
        return devices.ScanResult(path=str(out), filename=out.name, data_url="data:,")

    monkeypatch.setattr(devices, "scan_from_wia", fake_scan)
    out = await ScanFromDeviceTool(user_id=3).invoke({"run_ocr": False})
    assert '"filename": "scan_1.png"' in out and str(data_dir / "scans" / "u3") in out.replace("\\\\", "\\")
    assert seen == [3]
    assert actuator_log.read_log(3)[0]["actuator"] == "scanner"

    async def broken_scan(user_id, device_id=None):
        raise RuntimeError("No WIA scanner found.")

    monkeypatch.setattr(devices, "scan_from_wia", broken_scan)
    assert await ScanFromDeviceTool(user_id=3).invoke({}) == "Error: No WIA scanner found."
    assert actuator_log.read_log(3)[0]["ok"] is False


def test_print_and_scan_routes_need_login_and_are_logged(monkeypatch, tmp_path):
    from xone_agent.server import app

    async def fake_print(file_path, printer_name=None):
        return "Sent 'a.pdf' to printer."

    async def fake_scan(user_id, device_id=None):
        return devices.ScanResult(path="x", filename="scan_9.png", data_url="data:,")

    monkeypatch.setattr(devices, "print_file", fake_print)
    monkeypatch.setattr(devices, "scan_from_wia", fake_scan)
    client = TestClient(app)
    for path in ("/devices/printers", "/devices/scanners"):
        assert client.get(path).status_code == 401
    assert client.post("/devices/print", json={"file_path": "a.pdf"}).status_code == 401
    assert client.post("/devices/scan", json={}).status_code == 401

    assert client.post("/devices/print", json={"file_path": str(tmp_path / "a.pdf")}, headers=login_headers(1)).status_code == 200
    assert client.post("/devices/scan", json={}, headers=login_headers(1)).status_code == 200
    log = actuator_log.read_log(1)
    assert [(e["actuator"], e["source"]) for e in log[:2]] == [("scanner", "user"), ("printer", "user")]
