from __future__ import annotations

import json
import urllib.request

import pytest

from xone_agent import devices
from xone_agent.mobile_bridge import MobileBridge
from xone_agent.tools.device_tools import (
    ListPrintersTool,
    ListScannersTool,
    PrintDocumentTool,
    ScanFromDeviceTool,
)


@pytest.mark.asyncio
async def test_device_tools_list_and_stage_print(monkeypatch):
    monkeypatch.setattr(
        devices,
        "list_printers",
        lambda: _async_val([devices.PrinterInfo("HP LaserJet", "HP", "USB001", True, "3")]),
    )
    monkeypatch.setattr(
        devices,
        "list_scanners",
        lambda: _async_val([devices.ScannerInfo("wia-1", "HP ScanJet / MFP", "HP")]),
    )

    printers_json = json.loads(await ListPrintersTool().run())
    assert printers_json["printers"][0]["name"] == "HP LaserJet"

    scanners_json = json.loads(await ListScannersTool().run())
    assert scanners_json["scanners"][0]["device_id"] == "wia-1"

    print_json = json.loads(await PrintDocumentTool().run(file_path="C:\\doc.pdf", printer_name="HP LaserJet"))
    assert print_json["ui_action"] == "print_document"
    assert print_json["file_path"] == "C:\\doc.pdf"
    assert print_json["printer_name"] == "HP LaserJet"


@pytest.mark.asyncio
async def test_scan_from_device_tool(monkeypatch, tmp_path):
    monkeypatch.setenv("XONE_DATA_DIR", str(tmp_path))
    img_path = tmp_path / "scan.png"
    img_path.write_bytes(b"fake-png")
    monkeypatch.setattr(
        devices,
        "scan_from_wia",
        lambda user_id, device_id=None: _async_val(
            devices.ScanResult(path=str(img_path), filename="scan.png", data_url="data:image/png;base64,ZmFrZQ==")
        ),
    )
    monkeypatch.setattr("xone_agent.tools.device_tools.ocr.image_to_text", lambda _p: "HELLO SCAN")

    res = json.loads(await ScanFromDeviceTool(user_id=1).invoke({"device_id": "wia-1", "run_ocr": True}))
    assert res["filename"] == "scan.png"
    assert res["ocr_text"] == "HELLO SCAN"


def test_mobile_bridge_pairing_and_upload(monkeypatch, tmp_path):
    monkeypatch.setenv("XONE_DATA_DIR", str(tmp_path))
    mb = MobileBridge()
    info = mb.start(1, default_mode="scan")
    try:
        assert info["active"] is True
        assert info["qr_svg_data_url"].startswith("data:image/svg+xml;base64,")
        url: str = info["url"]
        token = url.split("token=")[1].split("&")[0]
        base = url.split("/m?")[0]

        # Unauthorized upload must be rejected
        req_bad = urllib.request.Request(f"{base}/m/upload?token=wrong&mode=scan", data=b"abc", method="POST")
        with pytest.raises(urllib.error.HTTPError) as exc_info:
            urllib.request.urlopen(req_bad, timeout=5)
        assert exc_info.value.code == 403

        # Valid upload lands in inbox
        req_ok = urllib.request.Request(
            f"{base}/m/upload?token={token}&mode=scan",
            data=b"jpeg-bytes",
            headers={"Content-Type": "image/jpeg"},
            method="POST",
        )
        with urllib.request.urlopen(req_ok, timeout=5) as resp:
            assert resp.status == 200
            uploaded = json.loads(resp.read().decode("utf-8"))

        items = mb.list_inbox(1, mode="scan")
        assert len(items) == 1
        assert items[0]["id"] == uploaded["id"]
        assert items[0]["data_url"].startswith("data:image/jpeg;base64,")
        assert (tmp_path / "mobile_inbox" / "u1" / items[0]["filename"]).is_file()

        # Another XONE user sees nothing, can't delete it, and can't stop user 1's session.
        assert mb.list_inbox(2) == []
        assert mb.clear_item(2, uploaded["id"]) is False
        mb.stop(2)
        assert mb.status(1)["active"] is True and mb.status(2)["active"] is False

        # When user 2 pairs, user 1's token stops working.
        info2 = mb.start(2, default_mode="scan")
        assert info2["url"] != url
        req_old = urllib.request.Request(f"{base}/m/upload?token={token}&mode=scan", data=b"x", method="POST")
        with pytest.raises(urllib.error.URLError):
            urllib.request.urlopen(req_old, timeout=5)

        assert mb.clear_item(1, uploaded["id"]) is True
        assert mb.list_inbox(1, mode="scan") == []
    finally:
        mb.shutdown()


async def _async_val(val):
    return val
