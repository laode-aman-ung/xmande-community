import { PDFDocument } from "pdf-lib";
import { type PointerEvent as ReactPointerEvent, type ReactNode, useCallback, useEffect, useRef, useState } from "react";
import { IconSave, ToolbarIcon, iconBtnStyle } from "../components/ToolbarIcon";
import { fsRead } from "../lib/api";
import { useShareSlot } from "../lib/shareView";
import ShareViewMenu from "../workspace/ShareViewMenu";

type Tool = "select" | "pen" | "highlighter" | "laser" | "line" | "arrow" | "rect" | "ellipse" | "text" | "sticky" | "eraser";
type BoardBg = "light" | "dark" | "grid" | "dots";

interface Point {
  x: number;
  y: number;
}

type BoardItem =
  | {
      id: string;
      kind: "path";
      points: Point[];
      color: string;
      width: number;
      opacity: number;
    }
  | {
      id: string;
      kind: "shape";
      shape: "line" | "arrow" | "rect" | "ellipse";
      x1: number;
      y1: number;
      x2: number;
      y2: number;
      color: string;
      width: number;
    }
  | {
      id: string;
      kind: "text";
      x: number;
      y: number;
      text: string;
      color: string;
      fontSize: number;
    }
  | {
      id: string;
      kind: "sticky";
      x: number;
      y: number;
      w: number;
      h: number;
      text: string;
      fill: string;
    };

interface BoardPage {
  id: string;
  items: BoardItem[];
}

interface Props {
  tabId: string;
  initialPath?: string | null;
  onFilePathChange?: (path: string | null) => void;
}

const BOARD_W = 1280;
const BOARD_H = 720;

const COLORS = ["#111827", "#ffffff", "#2563eb", "#dc2626", "#16a34a", "#d97706"];
const STICKY_COLORS = ["#fef08a", "#bfdbfe", "#bbf7d0", "#fecaca"];

const TOOLS: { id: Tool; title: string; icon: ReactNode }[] = [
  {
    id: "select",
    title: "Select & Move",
    icon: (
      <ToolbarIcon>
        <path d="M5 3l14 9-6 1.5L10 20z" />
      </ToolbarIcon>
    ),
  },
  {
    id: "pen",
    title: "Pen",
    icon: (
      <ToolbarIcon>
        <path d="M12 19l7-7 3 3-7 7-3-3z" />
        <path d="M18 13l-1.5-7.5L2 2l3.5 14.5L13 18l5-5z" />
      </ToolbarIcon>
    ),
  },
  {
    id: "highlighter",
    title: "Highlighter",
    icon: (
      <ToolbarIcon>
        <path d="m9 11-6 6v3h9l3-3" />
        <path d="m22 12-4.6 4.6a2 2 0 0 1-2.8 0l-5.2-5.2a2 2 0 0 1 0-2.8L14 4" />
      </ToolbarIcon>
    ),
  },
  {
    id: "laser",
    title: "Laser Pointer",
    icon: (
      <ToolbarIcon>
        <circle cx="12" cy="12" r="3" />
        <path d="M12 2v4M12 18v4M2 12h4M18 12h4" />
      </ToolbarIcon>
    ),
  },
  {
    id: "line",
    title: "Line",
    icon: (
      <ToolbarIcon>
        <line x1="5" y1="19" x2="19" y2="5" />
      </ToolbarIcon>
    ),
  },
  {
    id: "arrow",
    title: "Arrow",
    icon: (
      <ToolbarIcon>
        <line x1="5" y1="19" x2="19" y2="5" />
        <polyline points="9 5 19 5 19 15" />
      </ToolbarIcon>
    ),
  },
  {
    id: "rect",
    title: "Rectangle",
    icon: (
      <ToolbarIcon>
        <rect x="4" y="5" width="16" height="14" rx="2" />
      </ToolbarIcon>
    ),
  },
  {
    id: "ellipse",
    title: "Circle / Ellipse",
    icon: (
      <ToolbarIcon>
        <circle cx="12" cy="12" r="8" />
      </ToolbarIcon>
    ),
  },
  {
    id: "text",
    title: "Text",
    icon: (
      <ToolbarIcon>
        <polyline points="4 7 4 4 20 4 20 7" />
        <line x1="9" y1="20" x2="15" y2="20" />
        <line x1="12" y1="4" x2="12" y2="20" />
      </ToolbarIcon>
    ),
  },
  {
    id: "sticky",
    title: "Sticky Note",
    icon: (
      <ToolbarIcon>
        <path d="M15.5 3H5a2 2 0 0 0-2 2v14c0 1.1.9 2 2 2h14a2 2 0 0 0 2-2V8.5L15.5 3Z" />
        <path d="M15 3v6h6" />
      </ToolbarIcon>
    ),
  },
  {
    id: "eraser",
    title: "Eraser",
    icon: (
      <ToolbarIcon>
        <path d="m7 21-4.3-4.3c-1-1-1-2.5 0-3.4l9.6-9.6c1-1 2.5-1 3.4 0l5.6 5.6c1 1 1 2.5 0 3.4L13 21" />
        <path d="M22 21H7" />
      </ToolbarIcon>
    ),
  },
];

function escapeXml(text: string): string {
  return text
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");
}

function pointsToSvgPath(pts: Point[]): string {
  if (pts.length === 0) return "";
  if (pts.length === 1) return `M ${pts[0].x} ${pts[0].y} L ${pts[0].x + 0.1} ${pts[0].y + 0.1}`;
  return pts.map((p, i) => `${i === 0 ? "M" : "L"} ${p.x.toFixed(1)} ${p.y.toFixed(1)}`).join(" ");
}

function hitTestItem(item: BoardItem, p: Point): boolean {
  const pad = 12;
  if (item.kind === "path") {
    return item.points.some((pt) => Math.hypot(pt.x - p.x, pt.y - p.y) <= Math.max(pad, item.width + 6));
  }
  if (item.kind === "shape") {
    const minX = Math.min(item.x1, item.x2) - pad;
    const maxX = Math.max(item.x1, item.x2) + pad;
    const minY = Math.min(item.y1, item.y2) - pad;
    const maxY = Math.max(item.y1, item.y2) + pad;
    return p.x >= minX && p.x <= maxX && p.y >= minY && p.y <= maxY;
  }
  if (item.kind === "text") {
    const approxW = Math.max(60, item.text.length * item.fontSize * 0.6);
    const lines = item.text.split("\n").length;
    const approxH = lines * item.fontSize * 1.3;
    return p.x >= item.x - 6 && p.x <= item.x + approxW && p.y >= item.y - item.fontSize && p.y <= item.y + approxH;
  }
  return p.x >= item.x && p.x <= item.x + item.w && p.y >= item.y && p.y <= item.y + item.h;
}

function moveItemBy(item: BoardItem, dx: number, dy: number): BoardItem {
  if (item.kind === "path") {
    return { ...item, points: item.points.map((pt) => ({ x: pt.x + dx, y: pt.y + dy })) };
  }
  if (item.kind === "shape") {
    return { ...item, x1: item.x1 + dx, y1: item.y1 + dy, x2: item.x2 + dx, y2: item.y2 + dy };
  }
  return { ...item, x: item.x + dx, y: item.y + dy };
}

function renderSvgMarkup(
  items: BoardItem[],
  bg: BoardBg,
  laserPts: Point[],
  selectedId: string | null,
): string {
  const isDark = bg === "dark";
  const bgColor = isDark ? "#111827" : "#ffffff";

  const defs = `
    <defs>
      <pattern id="wb-grid" width="32" height="32" patternUnits="userSpaceOnUse">
        <path d="M 32 0 L 0 0 0 32" fill="none" stroke="#e5e7eb" stroke-width="1"/>
      </pattern>
      <pattern id="wb-dots" width="24" height="24" patternUnits="userSpaceOnUse">
        <circle cx="12" cy="12" r="1.4" fill="#cbd5e1"/>
      </pattern>
    </defs>
  `;

  const bgOverlay =
    bg === "grid"
      ? `<rect width="${BOARD_W}" height="${BOARD_H}" fill="url(#wb-grid)"/>`
      : bg === "dots"
        ? `<rect width="${BOARD_W}" height="${BOARD_H}" fill="url(#wb-dots)"/>`
        : "";

  const elements = items
    .map((item) => {
      const selOutline = item.id === selectedId ? ' filter="drop-shadow(0 0 3px #3b82f6)"' : "";
      if (item.kind === "path") {
        return `<path d="${pointsToSvgPath(item.points)}" fill="none" stroke="${item.color}" stroke-width="${item.width}" stroke-linecap="round" stroke-linejoin="round" stroke-opacity="${item.opacity}"${selOutline}/>`;
      }
      if (item.kind === "shape") {
        if (item.shape === "line" || item.shape === "arrow") {
          const line = `<line x1="${item.x1}" y1="${item.y1}" x2="${item.x2}" y2="${item.y2}" stroke="${item.color}" stroke-width="${item.width}" stroke-linecap="round"${selOutline}/>`;
          if (item.shape === "line") return line;
          const angle = Math.atan2(item.y2 - item.y1, item.x2 - item.x1);
          const headLen = Math.max(12, item.width * 4);
          const ax1 = item.x2 - headLen * Math.cos(angle - Math.PI / 6);
          const ay1 = item.y2 - headLen * Math.sin(angle - Math.PI / 6);
          const ax2 = item.x2 - headLen * Math.cos(angle + Math.PI / 6);
          const ay2 = item.y2 - headLen * Math.sin(angle + Math.PI / 6);
          return `${line}<polygon points="${item.x2},${item.y2} ${ax1},${ay1} ${ax2},${ay2}" fill="${item.color}"/>`;
        }
        const x = Math.min(item.x1, item.x2);
        const y = Math.min(item.y1, item.y2);
        const w = Math.abs(item.x2 - item.x1);
        const h = Math.abs(item.y2 - item.y1);
        if (item.shape === "rect") {
          return `<rect x="${x}" y="${y}" width="${w}" height="${h}" fill="none" stroke="${item.color}" stroke-width="${item.width}" rx="4"${selOutline}/>`;
        }
        return `<ellipse cx="${x + w / 2}" cy="${y + h / 2}" rx="${w / 2}" ry="${h / 2}" fill="none" stroke="${item.color}" stroke-width="${item.width}"${selOutline}/>`;
      }
      if (item.kind === "text") {
        const lines = item.text.split("\n");
        const tspans = lines
          .map((ln, idx) => `<tspan x="${item.x}" dy="${idx === 0 ? 0 : item.fontSize * 1.25}">${escapeXml(ln)}</tspan>`)
          .join("");
        return `<text x="${item.x}" y="${item.y}" fill="${item.color}" font-size="${item.fontSize}" font-family="system-ui, -apple-system, sans-serif"${selOutline}>${tspans}</text>`;
      }
      // sticky note
      const lines = item.text.split("\n");
      const tspans = lines
        .map((ln, idx) => `<tspan x="${item.x + 12}" dy="${idx === 0 ? 0 : 20}">${escapeXml(ln)}</tspan>`)
        .join("");
      return `
        <g${selOutline}>
          <rect x="${item.x}" y="${item.y}" width="${item.w}" height="${item.h}" rx="8" fill="${item.fill}" stroke="rgba(0,0,0,0.16)" stroke-width="1.5"/>
          <text x="${item.x + 12}" y="${item.y + 28}" fill="#111827" font-size="16" font-family="system-ui, -apple-system, sans-serif">${tspans}</text>
        </g>
      `;
    })
    .join("\n");

  const laser =
    laserPts.length > 0
      ? `<path d="${pointsToSvgPath(laserPts)}" fill="none" stroke="#ef4444" stroke-width="5" stroke-linecap="round" stroke-opacity="0.85"/><circle cx="${laserPts[laserPts.length - 1].x}" cy="${laserPts[laserPts.length - 1].y}" r="7" fill="#ef4444"/>`
      : "";

  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${BOARD_W} ${BOARD_H}" width="${BOARD_W}" height="${BOARD_H}" style="width:100%;height:100%;display:block;background:${bgColor}">${defs}<rect width="${BOARD_W}" height="${BOARD_H}" fill="${bgColor}"/>${bgOverlay}${elements}${laser}</svg>`;
}

function baseName(p: string): string {
  return p.split(/[/\\]/).pop() || p;
}

function base64ToBytes(base64: string): Uint8Array {
  const binary = atob(base64);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) bytes[i] = binary.charCodeAt(i);
  return bytes;
}

function bytesToBase64(bytes: Uint8Array): string {
  let binary = "";
  const chunkSize = 0x8000;
  for (let i = 0; i < bytes.length; i += chunkSize) {
    binary += String.fromCharCode(...bytes.subarray(i, i + chunkSize));
  }
  return btoa(binary);
}

async function svgToPngDataUrl(svgString: string): Promise<string> {
  const svgBlob = new Blob([svgString], { type: "image/svg+xml;charset=utf-8" });
  const url = URL.createObjectURL(svgBlob);
  try {
    const img = new Image();
    await new Promise<void>((resolve, reject) => {
      img.onload = () => resolve();
      img.onerror = () => reject(new Error("Failed to render whiteboard SVG."));
      img.src = url;
    });
    const canvas = document.createElement("canvas");
    canvas.width = BOARD_W;
    canvas.height = BOARD_H;
    const ctx = canvas.getContext("2d");
    if (!ctx) throw new Error("Canvas unavailable.");
    ctx.drawImage(img, 0, 0, BOARD_W, BOARD_H);
    return canvas.toDataURL("image/png");
  } finally {
    URL.revokeObjectURL(url);
  }
}

export default function WhiteboardView({ initialPath, onFilePathChange }: Props) {
  const [pages, setPages] = useState<BoardPage[]>([{ id: crypto.randomUUID(), items: [] }]);
  const [pageIdx, setPageIdx] = useState(0);
  const [tool, setTool] = useState<Tool>("pen");
  const [color, setColor] = useState<string>(COLORS[0]);
  const [strokeWidth, setStrokeWidth] = useState<number>(4);
  const [bg, setBg] = useState<BoardBg>("light");
  const [filePath, setFilePath] = useState<string | null>(initialPath ?? null);
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [status, setStatus] = useState<string | null>(null);

  const [history, setHistory] = useState<BoardPage[][]>([]);
  const [redoStack, setRedoStack] = useState<BoardPage[][]>([]);
  const [draftItem, setDraftItem] = useState<BoardItem | null>(null);
  const [laserPts, setLaserPts] = useState<Point[]>([]);
  const [textModal, setTextModal] = useState<{ kind: "text" | "sticky"; x: number; y: number; value: string } | null>(null);

  const svgRef = useRef<SVGSVGElement | null>(null);
  const dragStartRef = useRef<Point | null>(null);
  const laserTimerRef = useRef<number | null>(null);

  const currentPage = pages[pageIdx] ?? pages[0];

  const buildShareHtml = useCallback(
    (targetPages: BoardPage[] = pages, targetIdx: number = pageIdx, targetBg: BoardBg = bg, targetLaser: Point[] = laserPts) => {
      const p = targetPages[targetIdx] ?? targetPages[0];
      const svg = renderSvgMarkup(p?.items ?? [], targetBg, targetLaser, null);
      return `<!doctype html><html><head><meta charset="utf-8"><style>html,body{margin:0;height:100%;background:${
        targetBg === "dark" ? "#111827" : "#ffffff"
      };display:flex;align-items:center;justify-content:center;overflow:hidden;}</style></head><body>${svg}</body></html>`;
    },
    [pages, pageIdx, bg, laserPts],
  );

  const { slotId, syncHtml } = useShareSlot(() => ({
    title: filePath ? baseName(filePath) : "Whiteboard",
    html: buildShareHtml(),
  }));

  useEffect(() => {
    void syncHtml(buildShareHtml());
  }, [pages, pageIdx, bg, laserPts, buildShareHtml, syncHtml]);

  useEffect(() => {
    if (!initialPath) return;
    let cancelled = false;
    (async () => {
      try {
        const res = await fsRead(initialPath);
        if (cancelled || !res.content) return;
        const parsed = JSON.parse(res.content) as { pages?: BoardPage[]; bg?: BoardBg };
        if (Array.isArray(parsed.pages) && parsed.pages.length > 0) {
          setPages(parsed.pages);
          setPageIdx(0);
          if (parsed.bg) setBg(parsed.bg);
          setFilePath(initialPath);
        }
      } catch {
        // ignore invalid file
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [initialPath]);

  const commitPages = useCallback(
    (nextPages: BoardPage[]) => {
      setHistory((h) => [...h.slice(-29), pages]);
      setRedoStack([]);
      setPages(nextPages);
    },
    [pages],
  );

  const undo = useCallback(() => {
    setHistory((h) => {
      if (h.length === 0) return h;
      const prev = h[h.length - 1];
      setRedoStack((r) => [...r, pages]);
      setPages(prev);
      setPageIdx((idx) => Math.min(idx, prev.length - 1));
      return h.slice(0, -1);
    });
  }, [pages]);

  const redo = useCallback(() => {
    setRedoStack((r) => {
      if (r.length === 0) return r;
      const next = r[r.length - 1];
      setHistory((h) => [...h, pages]);
      setPages(next);
      setPageIdx((idx) => Math.min(idx, next.length - 1));
      return r.slice(0, -1);
    });
  }, [pages]);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === "z") {
        if (textModal) return;
        e.preventDefault();
        if (e.shiftKey) redo();
        else undo();
      } else if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === "y") {
        if (textModal) return;
        e.preventDefault();
        redo();
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [undo, redo, textModal]);

  function toBoardPoint(e: ReactPointerEvent<SVGSVGElement>): Point {
    const el = svgRef.current;
    if (!el) return { x: 0, y: 0 };
    const rect = el.getBoundingClientRect();
    return {
      x: Math.max(0, Math.min(BOARD_W, ((e.clientX - rect.left) / rect.width) * BOARD_W)),
      y: Math.max(0, Math.min(BOARD_H, ((e.clientY - rect.top) / rect.height) * BOARD_H)),
    };
  }

  function onPointerDown(e: ReactPointerEvent<SVGSVGElement>) {
    if (textModal) return;
    const pt = toBoardPoint(e);
    (e.currentTarget as Element).setPointerCapture?.(e.pointerId);
    dragStartRef.current = pt;

    if (tool === "text" || tool === "sticky") {
      setTextModal({ kind: tool, x: pt.x, y: pt.y, value: "" });
      dragStartRef.current = null;
      return;
    }

    if (tool === "select") {
      const hit = [...currentPage.items].reverse().find((item) => hitTestItem(item, pt));
      setSelectedId(hit?.id ?? null);
      return;
    }

    if (tool === "eraser") {
      const hit = [...currentPage.items].reverse().find((item) => hitTestItem(item, pt));
      if (hit) {
        commitPages(
          pages.map((pg, i) => (i === pageIdx ? { ...pg, items: pg.items.filter((it) => it.id !== hit.id) } : pg)),
        );
      }
      return;
    }

    if (tool === "laser") {
      if (laserTimerRef.current) window.clearTimeout(laserTimerRef.current);
      setLaserPts([pt]);
      return;
    }

    if (tool === "pen" || tool === "highlighter") {
      setDraftItem({
        id: crypto.randomUUID(),
        kind: "path",
        points: [pt],
        color,
        width: tool === "highlighter" ? strokeWidth * 3.5 : strokeWidth,
        opacity: tool === "highlighter" ? 0.35 : 1,
      });
      return;
    }

    if (tool === "line" || tool === "arrow" || tool === "rect" || tool === "ellipse") {
      setDraftItem({
        id: crypto.randomUUID(),
        kind: "shape",
        shape: tool,
        x1: pt.x,
        y1: pt.y,
        x2: pt.x,
        y2: pt.y,
        color,
        width: strokeWidth,
      });
    }
  }

  function onPointerMove(e: ReactPointerEvent<SVGSVGElement>) {
    const start = dragStartRef.current;
    if (!start) return;
    const pt = toBoardPoint(e);

    if (tool === "select" && selectedId) {
      const dx = pt.x - start.x;
      const dy = pt.y - start.y;
      dragStartRef.current = pt;
      setPages((prev) =>
        prev.map((pg, i) =>
          i === pageIdx
            ? { ...pg, items: pg.items.map((it) => (it.id === selectedId ? moveItemBy(it, dx, dy) : it)) }
            : pg,
        ),
      );
      return;
    }

    if (tool === "eraser") {
      const hit = [...currentPage.items].reverse().find((item) => hitTestItem(item, pt));
      if (hit) {
        commitPages(
          pages.map((pg, i) => (i === pageIdx ? { ...pg, items: pg.items.filter((it) => it.id !== hit.id) } : pg)),
        );
      }
      return;
    }

    if (tool === "laser") {
      setLaserPts((prev) => [...prev.slice(-24), pt]);
      return;
    }

    if (draftItem?.kind === "path") {
      setDraftItem({ ...draftItem, points: [...draftItem.points, pt] });
      return;
    }

    if (draftItem?.kind === "shape") {
      setDraftItem({ ...draftItem, x2: pt.x, y2: pt.y });
    }
  }

  function onPointerUp() {
    if (tool === "laser") {
      dragStartRef.current = null;
      if (laserTimerRef.current) window.clearTimeout(laserTimerRef.current);
      laserTimerRef.current = window.setTimeout(() => setLaserPts([]), 1500);
      return;
    }

    if (draftItem) {
      commitPages(pages.map((pg, i) => (i === pageIdx ? { ...pg, items: [...pg.items, draftItem] } : pg)));
      setDraftItem(null);
    }
    dragStartRef.current = null;
  }

  function commitTextModal() {
    if (!textModal) return;
    const text = textModal.value.trim();
    if (text) {
      const newItem: BoardItem =
        textModal.kind === "text"
          ? {
              id: crypto.randomUUID(),
              kind: "text",
              x: textModal.x,
              y: textModal.y,
              text,
              color,
              fontSize: Math.max(18, strokeWidth * 5),
            }
          : {
              id: crypto.randomUUID(),
              kind: "sticky",
              x: textModal.x,
              y: textModal.y,
              w: 220,
              h: 140,
              text,
              fill: STICKY_COLORS[currentPage.items.length % STICKY_COLORS.length],
            };
      commitPages(pages.map((pg, i) => (i === pageIdx ? { ...pg, items: [...pg.items, newItem] } : pg)));
    }
    setTextModal(null);
  }

  async function saveBoardJson() {
    const payload = JSON.stringify({ version: 1, bg, pages }, null, 2);
    const saved = await window.xone.saveFile(
      filePath ? baseName(filePath) : `whiteboard-${Date.now()}.xboard.json`,
      payload,
    );
    if (saved) {
      setFilePath(saved);
      onFilePathChange?.(saved);
      setStatus(`Saved ${baseName(saved)}`);
    }
  }

  async function exportPng() {
    const svg = renderSvgMarkup(currentPage.items, bg, [], null);
    const pngDataUrl = await svgToPngDataUrl(svg);
    const saved = await window.xone.saveFile(`whiteboard-page-${pageIdx + 1}-${Date.now()}.png`, pngDataUrl);
    if (saved) setStatus(`Exported PNG to ${baseName(saved)}`);
  }

  async function exportPdf() {
    const doc = await PDFDocument.create();
    for (const pg of pages) {
      const svg = renderSvgMarkup(pg.items, bg, [], null);
      const pngDataUrl = await svgToPngDataUrl(svg);
      const base64 = pngDataUrl.split(",")[1] ?? "";
      const img = await doc.embedPng(base64ToBytes(base64));
      const page = doc.addPage([BOARD_W * 0.75, BOARD_H * 0.75]);
      page.drawImage(img, { x: 0, y: 0, width: BOARD_W * 0.75, height: BOARD_H * 0.75 });
    }
    const pdfBytes = await doc.save();
    const saved = await window.xone.saveFile(
      `whiteboard-${Date.now()}.pdf`,
      `data:application/pdf;base64,${bytesToBase64(pdfBytes)}`,
    );
    if (saved) setStatus(`Exported PDF to ${baseName(saved)}`);
  }

  const renderItems = draftItem ? [...currentPage.items, draftItem] : currentPage.items;
  const isDark = bg === "dark";

  return (
    <div style={{ display: "flex", flexDirection: "column", height: "100%", gap: 8 }}>
      {/* Top Toolbar */}
      <div
        style={{
          display: "flex",
          gap: 4,
          alignItems: "center",
          flexWrap: "wrap",
          flexShrink: 0,
          padding: "4px 6px",
          background: "var(--x-l1)",
          borderRadius: 8,
          border: "1px solid var(--x-border)",
        }}
      >
        {TOOLS.map((t) => (
          <button
            key={t.id}
            onClick={() => setTool(t.id)}
            title={t.title}
            aria-label={t.title}
            style={{
              ...iconBtnStyle,
              background: tool === t.id ? "var(--x-accent)" : undefined,
              color: tool === t.id ? "#fff" : undefined,
            }}
          >
            {t.icon}
          </button>
        ))}

        <span style={{ width: 1, height: 18, background: "var(--x-border)", margin: "0 2px" }} />

        {COLORS.map((c) => (
          <button
            key={c}
            onClick={() => setColor(c)}
            aria-label={`Color ${c}`}
            title={`Warna ${c}`}
            style={{
              width: 16,
              height: 16,
              padding: 0,
              borderRadius: "50%",
              background: c,
              border: color === c ? "2px solid var(--x-info)" : "1px solid var(--x-border-strong)",
            }}
          />
        ))}

        <select
          aria-label="Ketebalan garis"
          title="Ketebalan garis"
          value={strokeWidth}
          onChange={(e) => setStrokeWidth(Number(e.target.value))}
          style={{ fontSize: 12, padding: "4px 6px" }}
        >
          <option value={2}>Tipis</option>
          <option value={4}>Sedang</option>
          <option value={8}>Tebal</option>
        </select>

        <select
          aria-label="Latar papan"
          title="Latar papan"
          value={bg}
          onChange={(e) => setBg(e.target.value as BoardBg)}
          style={{ fontSize: 12, padding: "4px 6px" }}
        >
          <option value="light">Polos</option>
          <option value="grid">Grid</option>
          <option value="dots">Dots</option>
          <option value="dark">Gelap</option>
        </select>

        <button onClick={undo} disabled={history.length === 0} title="Undo (Ctrl+Z)" aria-label="Undo" style={iconBtnStyle}>
          <ToolbarIcon>
            <path d="M3 7v6h6" />
            <path d="M21 17a9 9 0 0 0-9-9 9 9 0 0 0-6 2.3L3 13" />
          </ToolbarIcon>
        </button>
        <button onClick={redo} disabled={redoStack.length === 0} title="Redo (Ctrl+Y)" aria-label="Redo" style={iconBtnStyle}>
          <ToolbarIcon>
            <path d="M21 7v6h-6" />
            <path d="M3 17a9 9 0 0 1 9-9 9 9 0 0 1 6 2.3l3 2.7" />
          </ToolbarIcon>
        </button>
        <button
          onClick={() =>
            commitPages(pages.map((pg, i) => (i === pageIdx ? { ...pg, items: [] } : pg)))
          }
          title="Clear page"
          aria-label="Clear page"
          style={iconBtnStyle}
        >
          <ToolbarIcon>
            <polyline points="3 6 5 6 21 6" />
            <path d="M19 6v14a2 2 0 0 1-2 2H7a2 2 0 0 1-2-2V6m3 0V4a2 2 0 0 1 2-2h4a2 2 0 0 1 2 2v2" />
          </ToolbarIcon>
        </button>

        <span style={{ flex: 1 }} />

        <button
          onClick={() => setPageIdx((i) => Math.max(0, i - 1))}
          disabled={pageIdx === 0}
          title="Previous page"
          aria-label="Previous page"
          style={iconBtnStyle}
        >
          <ToolbarIcon>
            <polyline points="15 18 9 12 15 6" />
          </ToolbarIcon>
        </button>
        <span style={{ fontSize: 12, padding: "0 2px", whiteSpace: "nowrap" }}>
          {pageIdx + 1}/{pages.length}
        </span>
        <button
          onClick={() => setPageIdx((i) => Math.min(pages.length - 1, i + 1))}
          disabled={pageIdx === pages.length - 1}
          title="Next page"
          aria-label="Next page"
          style={iconBtnStyle}
        >
          <ToolbarIcon>
            <polyline points="9 18 15 12 9 6" />
          </ToolbarIcon>
        </button>
        <button
          onClick={() => {
            const next = [...pages, { id: crypto.randomUUID(), items: [] }];
            commitPages(next);
            setPageIdx(next.length - 1);
          }}
          title="New page"
          aria-label="New page"
          style={iconBtnStyle}
        >
          <ToolbarIcon>
            <line x1="12" y1="5" x2="12" y2="19" />
            <line x1="5" y1="12" x2="19" y2="12" />
          </ToolbarIcon>
        </button>

        <button onClick={() => void saveBoardJson()} title="Save (.xboard.json)" aria-label="Save" style={iconBtnStyle}>
          <IconSave />
        </button>
        <button onClick={() => void exportPng()} title="Export PNG" aria-label="Export PNG" style={iconBtnStyle}>
          <ToolbarIcon>
            <rect x="3" y="3" width="18" height="18" rx="2" ry="2" />
            <circle cx="8.5" cy="8.5" r="1.5" />
            <polyline points="21 15 16 10 5 21" />
          </ToolbarIcon>
        </button>
        <button onClick={() => void exportPdf()} title="Export PDF" aria-label="Export PDF" style={iconBtnStyle}>
          <ToolbarIcon>
            <path d="M14 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8z" />
            <polyline points="14 2 14 8 20 8" />
            <line x1="8" y1="13" x2="16" y2="13" />
            <line x1="8" y1="17" x2="14" y2="17" />
          </ToolbarIcon>
        </button>

        <ShareViewMenu
          slotId={slotId}
          path={filePath}
          iconOnly
          getOutView={() => ({
            title: filePath ? baseName(filePath) : "Whiteboard",
            html: buildShareHtml(),
          })}
          onStarted={(msg) => setStatus(msg)}
        />
      </div>

      {status && <div style={{ fontSize: 12, color: "var(--x-success)" }}>{status}</div>}

      {/* Board Canvas */}
      <div
        style={{
          flex: 1,
          minHeight: 0,
          position: "relative",
          background: isDark ? "#0b1120" : "#e5e7eb",
          borderRadius: 8,
          display: "flex",
          alignItems: "center",
          justifyContent: "center",
          overflow: "hidden",
          padding: 8,
        }}
      >
        <div
          style={{
            position: "relative",
            width: "100%",
            height: "100%",
            maxWidth: "100%",
            maxHeight: "100%",
            aspectRatio: `${BOARD_W} / ${BOARD_H}`,
            boxShadow: "0 6px 24px rgba(0,0,0,0.22)",
            borderRadius: 6,
            overflow: "hidden",
          }}
        >
          <svg
            ref={svgRef}
            viewBox={`0 0 ${BOARD_W} ${BOARD_H}`}
            style={{
              width: "100%",
              height: "100%",
              display: "block",
              background: isDark ? "#111827" : "#ffffff",
              cursor: tool === "select" ? "default" : tool === "eraser" ? "cell" : "crosshair",
              touchAction: "none",
            }}
            onPointerDown={onPointerDown}
            onPointerMove={onPointerMove}
            onPointerUp={onPointerUp}
            dangerouslySetInnerHTML={{
              __html: renderSvgMarkup(renderItems, bg, laserPts, selectedId)
                .replace(/^<svg[^>]*>/, "")
                .replace(/<\/svg>$/, ""),
            }}
          />

          {textModal && (
            <div
              style={{
                position: "absolute",
                left: `${(textModal.x / BOARD_W) * 100}%`,
                top: `${(textModal.y / BOARD_H) * 100}%`,
                transform: "translate(-10%, -10%)",
                background: "var(--x-l2)",
                border: "1px solid var(--x-border-strong)",
                borderRadius: 8,
                padding: 8,
                display: "flex",
                flexDirection: "column",
                gap: 6,
                zIndex: 20,
                boxShadow: "0 8px 24px rgba(0,0,0,0.35)",
              }}
            >
              <textarea
                autoFocus
                rows={3}
                placeholder={textModal.kind === "sticky" ? "Tulis sticky note..." : "Tulis teks..."}
                value={textModal.value}
                onChange={(e) => setTextModal({ ...textModal, value: e.target.value })}
                onKeyDown={(e) => {
                  if (e.key === "Enter" && (e.ctrlKey || e.metaKey)) commitTextModal();
                  if (e.key === "Escape") setTextModal(null);
                }}
                style={{ width: 200, fontSize: 13 }}
              />
              <div style={{ display: "flex", gap: 6, justifyContent: "flex-end" }}>
                <button onClick={() => setTextModal(null)} style={{ fontSize: 12 }}>
                  Cancel
                </button>
                <button onClick={commitTextModal} style={{ fontSize: 12 }}>
                  Add
                </button>
              </div>
            </div>
          )}
        </div>
      </div>
    </div>
  );
}
