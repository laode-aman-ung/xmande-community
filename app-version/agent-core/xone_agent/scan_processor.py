"""Document scan post-processing: 4-corner detection, perspective dewarp,
shadow removal / enhancement filters, rotation, and DPI/page-size normalization.
"""

from __future__ import annotations

import base64
import io
from typing import Literal

import cv2
import numpy as np
from PIL import Image, ImageOps

FilterMode = Literal["original", "clean_color", "grayscale", "bw"]
PageSize = Literal["auto", "a4", "letter"]

_ALLOWED_FILTERS = {"original", "clean_color", "grayscale", "bw"}
_ALLOWED_PAGE_SIZES = {"auto", "a4", "letter"}
_DEFAULT_CORNERS: list[list[float]] = [[0.0, 0.0], [1.0, 0.0], [1.0, 1.0], [0.0, 1.0]]


def decode_data_url(data_url: str) -> bytes:
    if "," in data_url and data_url.startswith("data:"):
        _, b64 = data_url.split(",", 1)
    else:
        b64 = data_url
    return base64.b64decode(b64)


def _load_bgr_upright(image_bytes: bytes) -> np.ndarray:
    """Decode image bytes, apply EXIF orientation, and return BGR uint8 ndarray."""
    with Image.open(io.BytesIO(image_bytes)) as img:
        upright = ImageOps.exif_transpose(img)
        rgb = upright.convert("RGB")
        arr = np.asarray(rgb, dtype=np.uint8)
    return cv2.cvtColor(arr, cv2.COLOR_RGB2BGR)


def _encode_jpeg_data_url(bgr: np.ndarray, quality: int = 88) -> str:
    ok, buf = cv2.imencode(".jpg", bgr, [int(cv2.IMWRITE_JPEG_QUALITY), int(quality)])
    if not ok:
        raise ValueError("Failed to encode processed image as JPEG.")
    b64 = base64.b64encode(buf.tobytes()).decode("ascii")
    return f"data:image/jpeg;base64,{b64}"


def _order_points(pts: np.ndarray) -> np.ndarray:
    """Order 4 points as [top-left, top-right, bottom-right, bottom-left]."""
    rect = np.zeros((4, 2), dtype=np.float32)
    s = pts.sum(axis=1)
    rect[0] = pts[np.argmin(s)]
    rect[2] = pts[np.argmax(s)]
    diff = np.diff(pts, axis=1)
    rect[1] = pts[np.argmin(diff)]
    rect[3] = pts[np.argmax(diff)]
    return rect


def _find_best_quad(binary_map: np.ndarray, img_area: float) -> np.ndarray | None:
    contours, _ = cv2.findContours(binary_map, cv2.RETR_EXTERNAL, cv2.CHAIN_APPROX_SIMPLE)
    contours = sorted(contours, key=cv2.contourArea, reverse=True)[:12]
    for cnt in contours:
        hull = cv2.convexHull(cnt)
        area = cv2.contourArea(hull)
        if area < img_area * 0.14:
            break
        if area > img_area * 0.97:
            continue
        peri = cv2.arcLength(hull, True)
        for eps in (0.02, 0.03, 0.04, 0.06):
            approx = cv2.approxPolyDP(hull, eps * peri, True)
            if len(approx) == 4 and cv2.isContourConvex(approx):
                return approx.reshape(4, 2).astype(np.float32)
        # Fallback: minimum-area bounding box of the document hull if >4 vertices (e.g. finger/shadow on edge)
        rect = cv2.minAreaRect(hull)
        box_area = float(rect[1][0] * rect[1][1])
        if box_area > 0 and area / box_area >= 0.72:
            return cv2.boxPoints(rect).astype(np.float32)
    return None


def detect_document_corners(image_bytes: bytes) -> dict:
    """Detect the 4 normalized corners of a document in an image."""
    bgr = _load_bgr_upright(image_bytes)
    h, w = bgr.shape[:2]
    if h == 0 or w == 0:
        return {"detected": False, "corners": _DEFAULT_CORNERS, "width": w, "height": h}

    max_dim = 800.0
    scale = min(1.0, max_dim / max(h, w))
    small = cv2.resize(bgr, (max(1, int(w * scale)), max(1, int(h * scale))), interpolation=cv2.INTER_AREA)
    sh, sw = small.shape[:2]
    img_area = float(sh * sw)

    # Suppress inner text with morphological closing before edge detection
    morph_kernel = cv2.getStructuringElement(cv2.MORPH_RECT, (9, 9))
    smooth_doc = cv2.morphologyEx(small, cv2.MORPH_CLOSE, morph_kernel, iterations=2)
    gray = cv2.cvtColor(smooth_doc, cv2.COLOR_BGR2GRAY)
    blurred = cv2.GaussianBlur(gray, (5, 5), 0)

    # Strategy 1: Auto-Otsu Canny edges + morphological bridge
    otsu_hi, _ = cv2.threshold(blurred, 0, 255, cv2.THRESH_BINARY + cv2.THRESH_OTSU)
    low = max(15, int(otsu_hi * 0.4))
    high = max(60, int(otsu_hi))
    close_k = cv2.getStructuringElement(cv2.MORPH_RECT, (5, 5))

    best_quad: np.ndarray | None = None
    for c_low, c_high in ((low, high), (35, 120), (50, 150)):
        edges = cv2.Canny(blurred, c_low, c_high)
        closed = cv2.morphologyEx(edges, cv2.MORPH_CLOSE, close_k, iterations=2)
        best_quad = _find_best_quad(closed, img_area)
        if best_quad is not None:
            break

    # Strategy 2: Bright paper vs darker background in LAB luminance
    if best_quad is None:
        lab = cv2.cvtColor(smooth_doc, cv2.COLOR_BGR2LAB)
        l_ch = cv2.GaussianBlur(lab[:, :, 0], (7, 7), 0)
        _, bright_mask = cv2.threshold(l_ch, 0, 255, cv2.THRESH_BINARY + cv2.THRESH_OTSU)
        bright_mask = cv2.morphologyEx(bright_mask, cv2.MORPH_CLOSE, morph_kernel, iterations=2)
        best_quad = _find_best_quad(bright_mask, img_area)

    if best_quad is None:
        return {"detected": False, "corners": _DEFAULT_CORNERS, "width": w, "height": h}

    ordered = _order_points(best_quad)
    norm = [
        [round(float(np.clip(x / sw, 0.0, 1.0)), 4), round(float(np.clip(y / sh, 0.0, 1.0)), 4)]
        for x, y in ordered
    ]
    return {"detected": True, "corners": norm, "width": w, "height": h}


def _warp_perspective(bgr: np.ndarray, corners: list[list[float]]) -> np.ndarray:
    h, w = bgr.shape[:2]
    pts = np.array([[c[0] * w, c[1] * h] for c in corners], dtype=np.float32)
    ordered = _order_points(pts)
    tl, tr, br, bl = ordered

    width_top = float(np.linalg.norm(tr - tl))
    width_bot = float(np.linalg.norm(br - bl))
    max_w = max(1, int(round(max(width_top, width_bot))))

    height_right = float(np.linalg.norm(tr - br))
    height_left = float(np.linalg.norm(tl - bl))
    max_h = max(1, int(round(max(height_right, height_left))))

    dst = np.array(
        [[0, 0], [max_w - 1, 0], [max_w - 1, max_h - 1], [0, max_h - 1]],
        dtype=np.float32,
    )
    matrix = cv2.getPerspectiveTransform(ordered, dst)
    return cv2.warpPerspective(bgr, matrix, (max_w, max_h), flags=cv2.INTER_CUBIC)


def _apply_rotation(bgr: np.ndarray, rotate_deg: int) -> np.ndarray:
    deg = rotate_deg % 360
    if deg == 90:
        return cv2.rotate(bgr, cv2.ROTATE_90_CLOCKWISE)
    if deg == 180:
        return cv2.rotate(bgr, cv2.ROTATE_180)
    if deg == 270:
        return cv2.rotate(bgr, cv2.ROTATE_90_COUNTERCLOCKWISE)
    return bgr


def _normalize_illumination_bgr(bgr: np.ndarray) -> np.ndarray:
    """Remove uneven lighting/shadows, whiten paper background, and sharpen text."""
    h, w = bgr.shape[:2]
    # Estimate background on a downscaled copy so large text/tables never cause halos
    bg_scale = min(1.0, 512.0 / max(h, w, 1))
    sw = max(16, int(round(w * bg_scale)))
    sh = max(16, int(round(h * bg_scale)))
    small = cv2.resize(bgr, (sw, sh), interpolation=cv2.INTER_AREA)
    dilated = cv2.dilate(small, cv2.getStructuringElement(cv2.MORPH_ELLIPSE, (15, 15)))
    bg_small = cv2.medianBlur(dilated, 21)
    bg = cv2.resize(bg_small, (w, h), interpolation=cv2.INTER_LINEAR)
    bg = np.maximum(bg, 16)

    # Divide by estimated illumination and lift paper whites cleanly
    norm = np.clip((bgr.astype(np.float32) / bg.astype(np.float32)) * 255.0, 0, 255).astype(np.uint8)

    # Mild contrast boost on luminance + gentle unsharp mask for crisp text
    lab = cv2.cvtColor(norm, cv2.COLOR_BGR2LAB)
    l_ch, a_ch, b_ch = cv2.split(lab)
    clahe = cv2.createCLAHE(clipLimit=1.5, tileGridSize=(8, 8))
    l_ch = clahe.apply(l_ch)
    # Snap near-white background (>235) cleanly to white
    l_float = l_ch.astype(np.float32)
    l_float = np.clip((l_float - 8.0) * (255.0 / 232.0), 0.0, 255.0)
    l_ch = l_float.astype(np.uint8)
    merged = cv2.merge((l_ch, a_ch, b_ch))
    enhanced = cv2.cvtColor(merged, cv2.COLOR_LAB2BGR)

    blurred = cv2.GaussianBlur(enhanced, (0, 0), 1.2)
    return cv2.addWeighted(enhanced, 1.35, blurred, -0.35, 0)


def _apply_filter(bgr: np.ndarray, filter_mode: str) -> np.ndarray:
    mode = filter_mode if filter_mode in _ALLOWED_FILTERS else "clean_color"
    if mode == "original":
        return bgr
    if mode == "clean_color":
        return _normalize_illumination_bgr(bgr)
    if mode == "grayscale":
        clean = _normalize_illumination_bgr(bgr)
        gray = cv2.cvtColor(clean, cv2.COLOR_BGR2GRAY)
        return cv2.cvtColor(gray, cv2.COLOR_GRAY2BGR)
    # mode == "bw"
    clean = _normalize_illumination_bgr(bgr)
    gray = cv2.cvtColor(clean, cv2.COLOR_BGR2GRAY)
    bw = cv2.adaptiveThreshold(
        gray,
        255,
        cv2.ADAPTIVE_THRESH_GAUSSIAN_C,
        cv2.THRESH_BINARY,
        31,
        13,
    )
    return cv2.cvtColor(bw, cv2.COLOR_GRAY2BGR)


def _fit_to_page_and_dpi(bgr: np.ndarray, dpi: int, page_size: str) -> np.ndarray:
    target_dpi = dpi if dpi in {150, 200, 300} else 200
    size_mode = page_size if page_size in _ALLOWED_PAGE_SIZES else "auto"
    h, w = bgr.shape[:2]

    if size_mode == "auto":
        max_edge = int(round(11.69 * target_dpi))
        if max(h, w) > max_edge:
            scale = max_edge / float(max(h, w))
            return cv2.resize(bgr, (max(1, int(w * scale)), max(1, int(h * scale))), interpolation=cv2.INTER_AREA)
        return bgr

    short_in, long_in = (8.27, 11.69) if size_mode == "a4" else (8.5, 11.0)
    if w > h:
        canvas_w = int(round(long_in * target_dpi))
        canvas_h = int(round(short_in * target_dpi))
    else:
        canvas_w = int(round(short_in * target_dpi))
        canvas_h = int(round(long_in * target_dpi))

    margin = int(round(0.2 * target_dpi))
    avail_w = max(1, canvas_w - 2 * margin)
    avail_h = max(1, canvas_h - 2 * margin)
    scale = min(avail_w / float(w), avail_h / float(h))
    new_w = max(1, int(round(w * scale)))
    new_h = max(1, int(round(h * scale)))
    interp = cv2.INTER_AREA if scale < 1.0 else cv2.INTER_CUBIC
    resized = cv2.resize(bgr, (new_w, new_h), interpolation=interp)

    canvas = np.full((canvas_h, canvas_w, 3), 255, dtype=np.uint8)
    off_x = (canvas_w - new_w) // 2
    off_y = (canvas_h - new_h) // 2
    canvas[off_y : off_y + new_h, off_x : off_x + new_w] = resized
    return canvas


def process_scan_image(
    image_bytes: bytes,
    *,
    corners: list[list[float]] | None = None,
    rotate_deg: int = 0,
    filter_mode: str = "clean_color",
    dpi: int = 200,
    page_size: str = "auto",
) -> dict:
    """Apply perspective crop, rotation, enhancement filter, and DPI/page sizing."""
    bgr = _load_bgr_upright(image_bytes)

    if corners and len(corners) == 4:
        is_full = all(
            abs(c[0] - d[0]) < 1e-3 and abs(c[1] - d[1]) < 1e-3
            for c, d in zip(corners, _DEFAULT_CORNERS, strict=True)
        )
        if not is_full:
            bgr = _warp_perspective(bgr, corners)

    if rotate_deg % 360 != 0:
        bgr = _apply_rotation(bgr, rotate_deg)

    bgr = _apply_filter(bgr, filter_mode)
    bgr = _fit_to_page_and_dpi(bgr, dpi, page_size)

    quality = 82 if dpi <= 150 else (88 if dpi <= 200 else 92)
    h, w = bgr.shape[:2]
    return {
        "data_url": _encode_jpeg_data_url(bgr, quality=quality),
        "width": w,
        "height": h,
    }
