import { type MouseEvent, useEffect, useRef, useState } from "react";
import { fsRead, fsWrite, ocrImage } from "../lib/api";
import { publishAppContext } from "../lib/appContextBridge";
import { IconOpen, IconSave, IconSaveAs, ToolbarIcon, iconBtnStyle } from "../components/ToolbarIcon";

type Mode = "none" | "crop" | "draw" | "text";

const MIME_BY_EXT: Record<string, string> = {
  png: "image/png",
  jpg: "image/jpeg",
  jpeg: "image/jpeg",
  gif: "image/gif",
  webp: "image/webp",
  bmp: "image/bmp",
};

function extOf(p: string): string {
  const m = /\.([a-zA-Z0-9]+)$/.exec(p);
  return m ? m[1].toLowerCase() : "png";
}

function baseName(p: string): string {
  return p.split(/[\\/]/).filter(Boolean).pop() ?? p;
}

interface Point {
  x: number;
  y: number;
}

interface Props {
  tabId?: string;
  initialPath?: string | null;
  onFilePathChange?: (path: string) => void;
}

export default function ImageView({ tabId, initialPath, onFilePathChange }: Props = {}) {
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const wrapperRef = useRef<HTMLDivElement | null>(null);
  const drawingRef = useRef(false);
  const lastPointRef = useRef<Point | null>(null);

  const [filePath, setFilePath] = useState<string | null>(null);
  const [mime, setMime] = useState("image/png");
  const [history, setHistory] = useState<string[]>([]);
  const [ocrText, setOcrText] = useState<string | null>(null);
  const [ocrBusy, setOcrBusy] = useState(false);
  const [mode, setMode] = useState<Mode>("none");
  const [brightness, setBrightness] = useState(100);
  const [contrast, setContrast] = useState(100);
  const [status, setStatus] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [cropStart, setCropStart] = useState<Point | null>(null);
  const [cropEnd, setCropEnd] = useState<Point | null>(null);

  const current = history[history.length - 1] ?? null;

  function loadIntoCanvas(dataUrl: string): Promise<void> {
    return new Promise((resolve, reject) => {
      const img = new Image();
      img.onload = () => {
        const canvas = canvasRef.current;
        if (!canvas) return resolve();
        canvas.width = img.naturalWidth;
        canvas.height = img.naturalHeight;
        const ctx = canvas.getContext("2d");
        if (!ctx) return resolve();
        ctx.clearRect(0, 0, canvas.width, canvas.height);
        ctx.drawImage(img, 0, 0);
        resolve();
      };
      img.onerror = () => reject(new Error("Could not load image"));
      img.src = dataUrl;
    });
  }

  useEffect(() => {
    if (current) void loadIntoCanvas(current);
  }, [current]);

  function snapshot(): string {
    const canvas = canvasRef.current;
    return canvas ? canvas.toDataURL(mime === "image/jpeg" ? "image/jpeg" : "image/png") : "";
  }

  function pushHistory() {
    const snap = snapshot();
    if (snap) setHistory((h) => [...h, snap]);
  }

  function undo() {
    setHistory((h) => (h.length > 1 ? h.slice(0, -1) : h));
  }

  async function loadPath(path: string) {
    setBusy(true);
    setStatus(null);
    try {
      const { content } = await fsRead(path, "base64");
      const m = MIME_BY_EXT[extOf(path)] ?? "image/png";
      setMime(m);
      setFilePath(path);
      onFilePathChange?.(path);
      const dataUrl = `data:${m};base64,${content}`;
      await loadIntoCanvas(dataUrl);
      setHistory([dataUrl]);
      setMode("none");
    } catch (err) {
      setStatus(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(false);
    }
  }

  async function openImage() {
    const path = await window.xone.selectFile();
    if (path) await loadPath(path);
  }

  useEffect(() => {
    if (initialPath) void loadPath(initialPath);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [initialPath]);

  useEffect(() => {
    publishAppContext(tabId, {
      file_path: filePath,
      content: ocrText ? `Image OCR text:\n${ocrText}` : filePath ? `Image open: ${filePath}` : "",
    });
  }, [tabId, filePath, ocrText]);

  function withTempCopy(fn: (temp: HTMLCanvasElement, ctx: CanvasRenderingContext2D) => void) {
    const canvas = canvasRef.current;
    if (!canvas) return;
    const ctx = canvas.getContext("2d");
    if (!ctx) return;
    const temp = document.createElement("canvas");
    temp.width = canvas.width;
    temp.height = canvas.height;
    temp.getContext("2d")?.drawImage(canvas, 0, 0);
    fn(temp, ctx);
    pushHistory();
  }

  function rotate(deg: 90 | -90) {
    const canvas = canvasRef.current;
    if (!canvas) return;
    withTempCopy((temp, ctx) => {
      const newW = canvas.height;
      const newH = canvas.width;
      canvas.width = newW;
      canvas.height = newH;
      ctx.clearRect(0, 0, newW, newH);
      ctx.translate(newW / 2, newH / 2);
      ctx.rotate((deg * Math.PI) / 180);
      ctx.drawImage(temp, -temp.width / 2, -temp.height / 2);
      ctx.setTransform(1, 0, 0, 1, 0, 0);
    });
  }

  function flip(axis: "h" | "v") {
    const canvas = canvasRef.current;
    if (!canvas) return;
    withTempCopy((temp, ctx) => {
      ctx.clearRect(0, 0, canvas.width, canvas.height);
      ctx.save();
      if (axis === "h") {
        ctx.translate(canvas.width, 0);
        ctx.scale(-1, 1);
      } else {
        ctx.translate(0, canvas.height);
        ctx.scale(1, -1);
      }
      ctx.drawImage(temp, 0, 0);
      ctx.restore();
    });
  }

  function applyBrightnessContrast() {
    const canvas = canvasRef.current;
    if (!canvas) return;
    withTempCopy((temp, ctx) => {
      ctx.clearRect(0, 0, canvas.width, canvas.height);
      ctx.filter = `brightness(${brightness}%) contrast(${contrast}%)`;
      ctx.drawImage(temp, 0, 0);
      ctx.filter = "none";
    });
    setBrightness(100);
    setContrast(100);
  }

  function applyResize(newW: number, newH: number) {
    const canvas = canvasRef.current;
    if (!canvas || newW < 1 || newH < 1) return;
    withTempCopy((temp, ctx) => {
      canvas.width = newW;
      canvas.height = newH;
      ctx.clearRect(0, 0, newW, newH);
      ctx.drawImage(temp, 0, 0, newW, newH);
    });
  }

  function applyCrop() {
    const canvas = canvasRef.current;
    if (!canvas || !cropStart || !cropEnd) return;
    const x = Math.max(0, Math.min(cropStart.x, cropEnd.x));
    const y = Math.max(0, Math.min(cropStart.y, cropEnd.y));
    const w = Math.abs(cropEnd.x - cropStart.x);
    const h = Math.abs(cropEnd.y - cropStart.y);
    if (w < 4 || h < 4) return;
    withTempCopy((temp, ctx) => {
      canvas.width = w;
      canvas.height = h;
      ctx.clearRect(0, 0, w, h);
      ctx.drawImage(temp, x, y, w, h, 0, 0, w, h);
    });
    setCropStart(null);
    setCropEnd(null);
    setMode("none");
  }

  function canvasPoint(e: MouseEvent<HTMLCanvasElement>): Point {
    const canvas = canvasRef.current;
    if (!canvas) return { x: 0, y: 0 };
    const rect = canvas.getBoundingClientRect();
    const scaleX = canvas.width / rect.width;
    const scaleY = canvas.height / rect.height;
    return { x: (e.clientX - rect.left) * scaleX, y: (e.clientY - rect.top) * scaleY };
  }

  function handleMouseDown(e: MouseEvent<HTMLCanvasElement>) {
    const p = canvasPoint(e);
    if (mode === "crop") {
      setCropStart(p);
      setCropEnd(p);
    } else if (mode === "draw") {
      drawingRef.current = true;
      lastPointRef.current = p;
    } else if (mode === "text") {
      const text = window.prompt("Text to add:");
      const canvas = canvasRef.current;
      if (text && canvas) {
        const ctx = canvas.getContext("2d");
        if (ctx) {
          ctx.fillStyle = "#ff3b30";
          ctx.font = "28px sans-serif";
          ctx.fillText(text, p.x, p.y);
          pushHistory();
        }
      }
    }
  }

  function handleMouseMove(e: MouseEvent<HTMLCanvasElement>) {
    if (mode === "crop" && cropStart) {
      setCropEnd(canvasPoint(e));
    } else if (mode === "draw" && drawingRef.current && lastPointRef.current) {
      const canvas = canvasRef.current;
      const ctx = canvas?.getContext("2d");
      if (!canvas || !ctx) return;
      const p = canvasPoint(e);
      ctx.strokeStyle = "#ff3b30";
      ctx.lineWidth = 3;
      ctx.lineCap = "round";
      ctx.beginPath();
      ctx.moveTo(lastPointRef.current.x, lastPointRef.current.y);
      ctx.lineTo(p.x, p.y);
      ctx.stroke();
      lastPointRef.current = p;
    }
  }

  function handleMouseUp() {
    if (mode === "draw" && drawingRef.current) {
      drawingRef.current = false;
      pushHistory();
    }
  }

  async function save() {
    const canvas = canvasRef.current;
    if (!canvas) return;
    setBusy(true);
    try {
      const dataUrl = canvas.toDataURL(mime === "image/jpeg" ? "image/jpeg" : "image/png");
      const base64 = dataUrl.split(",")[1] ?? "";
      if (filePath) {
        await fsWrite(filePath, base64, "base64");
        setStatus(`Saved to ${filePath}`);
      } else {
        const saved = await window.xone.saveFile("image.png", dataUrl);
        if (saved) {
          setFilePath(saved);
          setStatus(`Saved to ${saved}`);
        }
      }
    } finally {
      setBusy(false);
    }
  }

  async function saveAs() {
    const canvas = canvasRef.current;
    if (!canvas) return;
    const dataUrl = canvas.toDataURL(mime === "image/jpeg" ? "image/jpeg" : "image/png");
    const defaultName = filePath ? baseName(filePath) : "image.png";
    const saved = await window.xone.saveFile(defaultName, dataUrl);
    if (saved) {
      setFilePath(saved);
      setStatus(`Saved to ${saved}`);
    }
  }

  async function extractText() {
    const el = canvasRef.current;
    if (!el) return;
    setOcrBusy(true);
    try {
      const blob = await new Promise<Blob | null>((resolve) => el.toBlob(resolve, "image/png"));
      if (!blob) throw new Error("Couldn't read the image.");
      setOcrText((await ocrImage(blob)) || "(No text found in this image.)");
    } catch (err) {
      setOcrText(`OCR failed: ${err instanceof Error ? err.message : String(err)}`);
    } finally {
      setOcrBusy(false);
    }
  }

  const canvas = canvasRef.current;

  return (
    <div style={{ display: "flex", flexDirection: "column", height: "100%", gap: 10 }}>
      <div style={{ display: "flex", gap: 6, flexWrap: "wrap", flexShrink: 0, alignItems: "center" }}>
        <button onClick={openImage} disabled={busy} title="Open image" aria-label="Open image" style={iconBtnStyle}>
          <IconOpen />
        </button>
        <button onClick={save} disabled={busy || !current} title="Save" aria-label="Save" style={iconBtnStyle}>
          <IconSave />
        </button>
        <button onClick={saveAs} disabled={busy || !current} title="Save As" aria-label="Save As" style={iconBtnStyle}>
          <IconSaveAs />
        </button>
        <button onClick={undo} disabled={history.length <= 1} title="Undo" aria-label="Undo" style={iconBtnStyle}>
          <ToolbarIcon>
            <path d="M3 7v6h6" />
            <path d="M21 17a9 9 0 0 0-9-9 9 9 0 0 0-6 2.3L3 13" />
          </ToolbarIcon>
        </button>
        <span style={{ width: 1, height: 20, background: "var(--x-l4)" }} />
        <button onClick={() => rotate(-90)} disabled={!current} title="Rotate left 90°" aria-label="Rotate left 90°" style={iconBtnStyle}>
          <ToolbarIcon>
            <path d="M3 12a9 9 0 1 0 3-6.7L3 8" />
            <polyline points="3 3 3 8 8 8" />
          </ToolbarIcon>
        </button>
        <button onClick={() => rotate(90)} disabled={!current} title="Rotate right 90°" aria-label="Rotate right 90°" style={iconBtnStyle}>
          <ToolbarIcon>
            <path d="M21 12a9 9 0 1 1-3-6.7L21 8" />
            <polyline points="21 3 21 8 16 8" />
          </ToolbarIcon>
        </button>
        <button onClick={() => flip("h")} disabled={!current} title="Flip horizontal" aria-label="Flip horizontal" style={iconBtnStyle}>
          <ToolbarIcon>
            <path d="M12 3v18" />
            <path d="m16 7 5 5-5 5V7z" />
            <path d="m8 7-5 5 5 5V7z" />
          </ToolbarIcon>
        </button>
        <button onClick={() => flip("v")} disabled={!current} title="Flip vertical" aria-label="Flip vertical" style={iconBtnStyle}>
          <ToolbarIcon>
            <path d="M3 12h18" />
            <path d="m7 8 5-5 5 5H7z" />
            <path d="m7 16 5 5 5-5H7z" />
          </ToolbarIcon>
        </button>
        <span style={{ width: 1, height: 20, background: "var(--x-l4)" }} />
        <button
          onClick={() => setMode((m) => (m === "crop" ? "none" : "crop"))}
          disabled={!current}
          title="Crop"
          aria-label="Crop"
          style={{ ...iconBtnStyle, background: mode === "crop" ? "#2b528c" : undefined }}
        >
          <ToolbarIcon>
            <path d="M6 2v14a2 2 0 0 0 2 2h14" />
            <path d="M18 22V8a2 2 0 0 0-2-2H2" />
          </ToolbarIcon>
        </button>
        {mode === "crop" && (
          <button onClick={applyCrop} disabled={!cropStart || !cropEnd} title="Apply crop" aria-label="Apply crop" style={iconBtnStyle}>
            <ToolbarIcon>
              <polyline points="20 6 9 17 4 12" />
            </ToolbarIcon>
          </button>
        )}
        <button
          onClick={() => setMode((m) => (m === "draw" ? "none" : "draw"))}
          disabled={!current}
          title="Draw"
          aria-label="Draw"
          style={{ ...iconBtnStyle, background: mode === "draw" ? "#2b528c" : undefined }}
        >
          <ToolbarIcon>
            <path d="M12 19l7-7 3 3-7 7-3-3z" />
            <path d="M18 13l-1.5-7.5L2 2l3.5 14.5L13 18l5-5z" />
            <path d="M2 2l7.586 7.586" />
          </ToolbarIcon>
        </button>
        <button
          onClick={() => setMode((m) => (m === "text" ? "none" : "text"))}
          disabled={!current}
          title="Add text"
          aria-label="Add text"
          style={{ ...iconBtnStyle, background: mode === "text" ? "#2b528c" : undefined }}
        >
          <ToolbarIcon>
            <polyline points="4 7 4 4 20 4 20 7" />
            <line x1="9" y1="20" x2="15" y2="20" />
            <line x1="12" y1="4" x2="12" y2="20" />
          </ToolbarIcon>
        </button>
        <span style={{ width: 1, height: 20, background: "var(--x-l4)" }} />
        <button
          onClick={extractText}
          disabled={!current || ocrBusy}
          title={ocrBusy ? "Reading text…" : "Extract text (offline OCR)"}
          aria-label="Extract text"
          style={iconBtnStyle}
        >
          <ToolbarIcon>
            <path d="M14 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8z" />
            <polyline points="14 2 14 8 20 8" />
            <line x1="8" y1="13" x2="16" y2="13" />
            <line x1="8" y1="17" x2="13" y2="17" />
          </ToolbarIcon>
        </button>
      </div>

      {ocrText !== null && (
        <div style={{ display: "flex", flexDirection: "column", gap: 6, flexShrink: 0 }}>
          <textarea readOnly rows={5} value={ocrText} style={{ resize: "vertical", fontSize: 13 }} />
          <div style={{ display: "flex", gap: 8 }}>
            <button onClick={() => void navigator.clipboard.writeText(ocrText)}>Copy text</button>
            <button onClick={() => setOcrText(null)}>Close</button>
            <span style={{ fontSize: 11, color: "var(--x-muted)", alignSelf: "center" }}>
              Tip: paste it to the Assistant to translate or summarize.
            </span>
          </div>
        </div>
      )}

      {current && (
        <div style={{ display: "flex", gap: 16, alignItems: "center", flexWrap: "wrap", flexShrink: 0, fontSize: 12 }}>
          <label>
            Brightness
            <input
              type="range"
              min={40}
              max={200}
              value={brightness}
              onChange={(e) => setBrightness(Number(e.target.value))}
            />
          </label>
          <label>
            Contrast
            <input
              type="range"
              min={40}
              max={200}
              value={contrast}
              onChange={(e) => setContrast(Number(e.target.value))}
            />
          </label>
          <button onClick={applyBrightnessContrast}>Apply</button>
          {canvas && (
            <>
              <span>
                {canvas.width} × {canvas.height}
              </span>
              <button
                onClick={() => {
                  const w = Number(window.prompt("New width (px):", String(canvas.width)) ?? canvas.width);
                  const h = Number(window.prompt("New height (px):", String(canvas.height)) ?? canvas.height);
                  applyResize(w, h);
                }}
              >
                Resize…
              </button>
            </>
          )}
        </div>
      )}

      {status && <p style={{ fontSize: 12, color: "var(--x-success)", flexShrink: 0 }}>{status}</p>}
      {!current && <p style={{ color: "var(--x-muted)" }}>Open an image to view or edit it.</p>}

      <div style={{ flex: 1, minHeight: 0, overflow: "auto" }}>
        <div ref={wrapperRef} style={{ position: "relative", display: "inline-block" }}>
          <canvas
            ref={canvasRef}
            onMouseDown={handleMouseDown}
            onMouseMove={handleMouseMove}
            onMouseUp={handleMouseUp}
            onMouseLeave={handleMouseUp}
            style={{
              display: "block",
              maxWidth: "100%",
              height: "auto",
              cursor: mode === "none" ? "default" : "crosshair",
              background: "var(--x-l0)",
              borderRadius: 6,
            }}
          />
          {mode === "crop" && cropStart && cropEnd && canvas && (
            <div
              style={{
                position: "absolute",
                left: `${(Math.min(cropStart.x, cropEnd.x) / canvas.width) * 100}%`,
                top: `${(Math.min(cropStart.y, cropEnd.y) / canvas.height) * 100}%`,
                width: `${(Math.abs(cropEnd.x - cropStart.x) / canvas.width) * 100}%`,
                height: `${(Math.abs(cropEnd.y - cropStart.y) / canvas.height) * 100}%`,
                border: "2px dashed #2b6cb0",
                pointerEvents: "none",
              }}
            />
          )}
        </div>
      </div>
    </div>
  );
}
