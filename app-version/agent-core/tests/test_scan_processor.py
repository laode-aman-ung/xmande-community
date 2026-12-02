import io

import numpy as np
from PIL import Image, ImageDraw

from xone_agent import scan_processor


def _make_doc_on_dark_bg_bytes() -> bytes:
    img = Image.new("RGB", (400, 500), (25, 25, 25))
    draw = ImageDraw.Draw(img)
    draw.rectangle([60, 70, 340, 430], fill=(245, 245, 245))
    draw.line([90, 140, 310, 140], fill=(20, 20, 20), width=4)
    draw.line([90, 180, 280, 180], fill=(20, 20, 20), width=4)
    buf = io.BytesIO()
    img.save(buf, format="JPEG")
    return buf.getvalue()


def test_detect_document_corners_finds_document():
    raw = _make_doc_on_dark_bg_bytes()
    res = scan_processor.detect_document_corners(raw)
    assert res["detected"] is True
    assert len(res["corners"]) == 4
    tl, tr, br, bl = res["corners"]
    assert 0.05 <= tl[0] <= 0.25 and 0.05 <= tl[1] <= 0.25
    assert 0.75 <= tr[0] <= 0.95 and 0.05 <= tr[1] <= 0.25
    assert 0.75 <= br[0] <= 0.95 and 0.75 <= br[1] <= 0.95
    assert 0.05 <= bl[0] <= 0.25 and 0.75 <= bl[1] <= 0.95


def test_process_scan_image_filters_and_a4_dpi():
    raw = _make_doc_on_dark_bg_bytes()
    corners = [[0.15, 0.14], [0.85, 0.14], [0.85, 0.86], [0.15, 0.86]]
    for mode in ("original", "clean_color", "grayscale", "bw"):
        out = scan_processor.process_scan_image(
            raw,
            corners=corners,
            rotate_deg=0,
            filter_mode=mode,
            dpi=150,
            page_size="a4",
        )
        assert out["data_url"].startswith("data:image/jpeg;base64,")
        assert out["width"] == int(round(8.27 * 150))
        assert out["height"] == int(round(11.69 * 150))


def test_process_scan_image_rotation_swaps_auto_dimensions():
    img = Image.new("RGB", (300, 200), (240, 240, 240))
    buf = io.BytesIO()
    img.save(buf, format="PNG")
    out = scan_processor.process_scan_image(
        buf.getvalue(),
        rotate_deg=90,
        filter_mode="original",
        dpi=150,
        page_size="auto",
    )
    assert out["width"] == 200
    assert out["height"] == 300
