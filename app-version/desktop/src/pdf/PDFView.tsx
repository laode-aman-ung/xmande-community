import { PDFDocument, degrees } from "pdf-lib";
import * as pdfjsLib from "pdfjs-dist";
import pdfWorkerUrl from "pdfjs-dist/build/pdf.worker.min.mjs?url";
import { useEffect, useState } from "react";
import { fsRead, fsWrite, importOfficeToPdf } from "../lib/api";
import { publishAppContext } from "../lib/appContextBridge";
import { useShareSlot } from "../lib/shareView";
import ShareViewMenu from "../workspace/ShareViewMenu";

pdfjsLib.GlobalWorkerOptions.workerSrc = pdfWorkerUrl;

function bytesToBase64(bytes: Uint8Array): string {
  let binary = "";
  const chunkSize = 0x8000;
  for (let i = 0; i < bytes.length; i += chunkSize) {
    binary += String.fromCharCode(...bytes.subarray(i, i + chunkSize));
  }
  return btoa(binary);
}

function base64ToBytes(base64: string): Uint8Array {
  const binary = atob(base64);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) bytes[i] = binary.charCodeAt(i);
  return bytes;
}

function baseName(p: string): string {
  return p.split(/[\\/]/).filter(Boolean).pop() ?? p;
}

interface Props {
  tabId?: string;
  initialPath?: string | null;
  isActive?: boolean;
  onFilePathChange?: (path: string) => void;
}

function Icon({ children }: { children: React.ReactNode }) {
  return (
    <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      {children}
    </svg>
  );
}

const iconBtnStyle: React.CSSProperties = {
  display: "inline-flex",
  alignItems: "center",
  justifyContent: "center",
  padding: "6px 8px",
};

export default function PDFView({ tabId, initialPath, isActive = true, onFilePathChange }: Props = {}) {
  const [bytes, setBytes] = useState<Uint8Array | null>(null);
  const [filePath, setFilePath] = useState<string | null>(null);
  const [sourcePath, setSourcePath] = useState<string | null>(null);
  const [thumbs, setThumbs] = useState<string[]>([]);
  const [pagesHiRes, setPagesHiRes] = useState<string[]>([]);
  const [selected, setSelected] = useState<number | null>(null);
  const [viewMode, setViewMode] = useState<"single" | "grid">("grid");
  const [fullView, setFullView] = useState(false);
  const [currentPage, setCurrentPage] = useState(0);

  function buildPdfShareHtml(): string {
    const imgsJson = JSON.stringify(pagesHiRes);
    const title = (filePath ? baseName(filePath) : "PDF Document").replace(/</g, "&lt;");
    return `<!doctype html>
<html>
<head>
<meta charset="utf-8" />
<title>${title}</title>
<style>
  html, body { margin: 0; padding: 0; height: 100%; background: #111; color: #eee; font-family: system-ui, sans-serif; display: flex; flex-direction: column; }
  .bar { display: flex; justify-content: center; align-items: center; padding: 6px 12px; background: #1b1d24; border-bottom: 1px solid #2b2f3a; font-size: 13px; }
  .stage { flex: 1; min-height: 0; display: flex; align-items: center; justify-content: center; overflow: auto; padding: 10px; }
  img { max-width: 100%; max-height: 100%; object-fit: contain; background: #fff; border-radius: 4px; }
  button { background: #2a2e38; color: #eee; border: 1px solid #444; border-radius: 6px; padding: 4px 10px; cursor: pointer; }
</style>
</head>
<body>
  <div class="bar">
    <div style="display:flex;align-items:center;gap:6px;">
      <button onclick="goTo(0)" title="First Page" aria-label="First Page">«</button>
      <button onclick="go(-1)" title="Previous Page" aria-label="Previous Page">←</button>
      <span id="pg" style="margin:0 6px;"></span>
      <button onclick="go(1)" title="Next Page" aria-label="Next Page">→</button>
      <button onclick="goTo(pages.length - 1)" title="Last Page" aria-label="Last Page">»</button>
    </div>
  </div>
  <div class="stage"><img id="img" /></div>
  <script>
    const pages = ${imgsJson};
    let idx = ${currentPage};
    function render() {
      document.getElementById('img').src = pages[idx] || '';
      document.getElementById('pg').textContent = (idx + 1) + ' / ' + pages.length;
    }
    window.__xoneSetPage = function(nextIdx) {
      idx = Math.max(0, Math.min(pages.length - 1, Number(nextIdx) || 0));
      render();
    };
    window.__xoneSetScroll = function(rx, ry) {
      const stage = document.querySelector('.stage');
      if (!stage) return;
      stage.scrollLeft = rx * Math.max(0, stage.scrollWidth - stage.clientWidth);
      stage.scrollTop = ry * Math.max(0, stage.scrollHeight - stage.clientHeight);
    };
    function goTo(nextIdx) {
      idx = Math.max(0, Math.min(pages.length - 1, Number(nextIdx) || 0));
      render();
      location.hash = 'xone-page=' + idx;
    }
    function go(d) {
      goTo(idx + d);
    }
    window.addEventListener('keydown', (e) => {
      if (e.key === 'ArrowRight' || e.key === 'PageDown') go(1);
      else if (e.key === 'ArrowLeft' || e.key === 'PageUp') go(-1);
      else if (e.key === 'Home') goTo(0);
      else if (e.key === 'End') goTo(pages.length - 1);
    });
    window.addEventListener('message', (e) => {
      const d = e.data;
      if (!d || typeof d !== 'object') return;
      if (d.type === 'xone-page') window.__xoneSetPage(d.index);
      else if (d.type === 'xone-scroll') window.__xoneSetScroll(d.rx || 0, d.ry || 0);
    });
    render();
  </script>
</body>
</html>`;
  }

  // Registered here — on PDFView itself, not inside ShareViewMenu — so the Multi-Tab Out-View
  // slot survives PDFView's own re-renders (Full View's separate JSX branch included).
  // ShareViewMenu can legitimately unmount/remount as that branch switches; this tab's slot must
  // not vanish when it does.
  const { slotId, syncPage, syncScroll } = useShareSlot(() => ({
    title: filePath ? baseName(filePath) : "PDF",
    html: buildPdfShareHtml(),
  }));

  function handleStageScroll(el: HTMLDivElement) {
    const maxX = el.scrollWidth - el.clientWidth;
    const maxY = el.scrollHeight - el.clientHeight;
    syncScroll(maxX > 0 ? el.scrollLeft / maxX : 0, maxY > 0 ? el.scrollTop / maxY : 0);
  }

  const [zoom, setZoom] = useState(1.0);
  const [fitWidth, setFitWidth] = useState(true);
  const [busy, setBusy] = useState(false);
  const [status, setStatus] = useState<string | null>(null);

  useEffect(() => {
    if (!bytes) {
      setThumbs([]);
      setPagesHiRes([]);
      return;
    }
    let cancelled = false;
    (async () => {
      try {
        const pdf = await pdfjsLib.getDocument({ data: bytes.slice() }).promise;
        const renderedThumbs: string[] = [];
        const renderedHiRes: string[] = [];
        for (let i = 1; i <= pdf.numPages; i++) {
          const page = await pdf.getPage(i);
          for (const [scale, target] of [
            [0.35, renderedThumbs],
            [1.8, renderedHiRes],
          ] as const) {
            const viewport = page.getViewport({ scale });
            const canvas = document.createElement("canvas");
            canvas.width = viewport.width;
            canvas.height = viewport.height;
            const ctx = canvas.getContext("2d");
            if (!ctx) continue;
            await page.render({ canvasContext: ctx, viewport }).promise;
            target.push(canvas.toDataURL());
          }
        }
        if (!cancelled) {
          setThumbs(renderedThumbs);
          setPagesHiRes(renderedHiRes);
          setCurrentPage((p) => Math.min(p, Math.max(0, renderedHiRes.length - 1)));
        }
      } catch (err) {
        if (!cancelled) setStatus(err instanceof Error ? err.message : String(err));
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [bytes]);

  async function loadPath(path: string) {
    setBusy(true);
    setStatus(null);
    try {
      if (/\.(docx|pptx)$/i.test(path)) {
        const res = await importOfficeToPdf(path);
        let pdfBase64 = res.pdf_base64;
        if (!pdfBase64 && res.html) {
          pdfBase64 = await window.xone.htmlToPdfBase64(res.html);
        }
        if (!pdfBase64) throw new Error("Failed to convert document to PDF.");
        setBytes(base64ToBytes(pdfBase64));
        setFilePath(null);
        setSourcePath(path);
        onFilePathChange?.(path);
        setSelected(null);
        return;
      }
      const { content } = await fsRead(path, "base64");
      setBytes(base64ToBytes(content));
      setFilePath(path);
      setSourcePath(path);
      onFilePathChange?.(path);
      setSelected(null);
    } catch (err) {
      setStatus(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(false);
    }
  }

  async function openPdf() {
    const path = await window.xone.selectFile();
    if (path) await loadPath(path);
  }

  async function importOffice() {
    const chosen = await window.xone.selectFile();
    if (chosen) await loadPath(chosen);
  }

  useEffect(() => {
    if (initialPath) void loadPath(initialPath);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [initialPath]);

  useEffect(() => {
    syncPage(currentPage);
  }, [currentPage, syncPage]);

  useEffect(() => {
    const activePath = filePath ?? sourcePath;
    const summary = pagesHiRes.length
      ? `PDF document (${pagesHiRes.length} pages, currently on page ${currentPage + 1})`
      : "";
    publishAppContext(tabId, { file_path: activePath, content: summary });
  }, [tabId, filePath, sourcePath, pagesHiRes.length, currentPage]);

  useEffect(() => {
    if (!isActive) return;
    return window.xone.onSharePageChanged((idx) => {
      setCurrentPage(Math.max(0, Math.min(pagesHiRes.length - 1, idx)));
    });
  }, [isActive, pagesHiRes.length]);

  useEffect(() => {
    if (!isActive || !bytes || pagesHiRes.length === 0) return;
    function onKeyDown(e: KeyboardEvent) {
      const tag = (e.target as HTMLElement | null)?.tagName;
      if (tag === "INPUT" || tag === "TEXTAREA" || tag === "SELECT") return;
      if (!fullView && viewMode !== "single") return;
      if (e.key === "ArrowRight" || e.key === "PageDown") {
        e.preventDefault();
        setCurrentPage((p) => Math.min(pagesHiRes.length - 1, p + 1));
      } else if (e.key === "ArrowLeft" || e.key === "PageUp") {
        e.preventDefault();
        setCurrentPage((p) => Math.max(0, p - 1));
      } else if (e.key === "Home") {
        e.preventDefault();
        setCurrentPage(0);
      } else if (e.key === "End") {
        e.preventDefault();
        setCurrentPage(pagesHiRes.length - 1);
      } else if (e.key === "Escape" && fullView) {
        e.preventDefault();
        setFullView(false);
      }
    }
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [isActive, bytes, pagesHiRes.length, fullView, viewMode]);

  async function save() {
    if (!bytes) return;
    setBusy(true);
    try {
      const base64 = bytesToBase64(bytes);
      if (filePath) {
        await fsWrite(filePath, base64, "base64");
        setStatus(`Saved to ${filePath}`);
      } else {
        const saved = await window.xone.saveFile("document.pdf", `data:application/pdf;base64,${base64}`);
        if (saved) {
          setFilePath(saved);
          setStatus(`Saved to ${saved}`);
        }
      }
    } catch (err) {
      setStatus(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(false);
    }
  }

  async function saveAs() {
    if (!bytes) return;
    setBusy(true);
    try {
      const base64 = bytesToBase64(bytes);
      const defaultName = filePath ? baseName(filePath) : "document.pdf";
      const saved = await window.xone.saveFile(defaultName, `data:application/pdf;base64,${base64}`);
      if (saved) {
        setFilePath(saved);
        setStatus(`Saved to ${saved}`);
      }
    } finally {
      setBusy(false);
    }
  }

  async function rotateSelected() {
    if (!bytes || selected === null) return;
    setBusy(true);
    try {
      const doc = await PDFDocument.load(bytes);
      const page = doc.getPage(selected);
      page.setRotation(degrees((page.getRotation().angle + 90) % 360));
      setBytes(await doc.save());
    } finally {
      setBusy(false);
    }
  }

  async function reorderTo(order: number[]) {
    if (!bytes) return;
    setBusy(true);
    try {
      const src = await PDFDocument.load(bytes);
      const newDoc = await PDFDocument.create();
      const copied = await newDoc.copyPages(src, order);
      copied.forEach((p) => newDoc.addPage(p));
      setBytes(await newDoc.save());
    } finally {
      setBusy(false);
    }
  }

  function deleteSelected() {
    if (selected === null) return;
    const order = thumbs.map((_, i) => i).filter((i) => i !== selected);
    setSelected(null);
    void reorderTo(order);
  }

  function moveSelected(direction: -1 | 1) {
    if (selected === null) return;
    const order = thumbs.map((_, i) => i);
    const target = selected + direction;
    if (target < 0 || target >= order.length) return;
    [order[selected], order[target]] = [order[target], order[selected]];
    setSelected(target);
    void reorderTo(order);
  }

  async function addBlankPage() {
    if (!bytes) return;
    setBusy(true);
    try {
      const doc = await PDFDocument.load(bytes);
      doc.addPage();
      setBytes(await doc.save());
    } finally {
      setBusy(false);
    }
  }

  async function mergeWith() {
    if (!bytes) return;
    const path = await window.xone.selectFile();
    if (!path) return;
    setBusy(true);
    try {
      const { content } = await fsRead(path, "base64");
      const otherBytes = base64ToBytes(content);
      const doc = await PDFDocument.load(bytes);
      const other = await PDFDocument.load(otherBytes);
      const copied = await doc.copyPages(other, other.getPageIndices());
      copied.forEach((p) => doc.addPage(p));
      setBytes(await doc.save());
      setStatus(`Merged pages from ${baseName(path)}`);
    } catch (err) {
      setStatus(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(false);
    }
  }

  if (fullView && bytes && pagesHiRes.length > 0) {
    return (
      <div style={{ display: "flex", flexDirection: "column", height: "100%", background: "var(--x-l0)" }}>
        <div
          style={{
            display: "flex",
            alignItems: "center",
            justifyContent: "space-between",
            gap: 8,
            padding: "6px 10px",
            background: "var(--x-l2)",
            borderBottom: "1px solid var(--x-border)",
            flexShrink: 0,
            fontSize: 12,
          }}
        >
          <span style={{ color: "var(--x-text)", overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>
            {currentPage + 1} / {pagesHiRes.length}
          </span>
          <div style={{ display: "flex", gap: 6, alignItems: "center" }}>
            <button onClick={() => setCurrentPage(0)} disabled={currentPage === 0} title="First Page" aria-label="First Page">
              «
            </button>
            <button onClick={() => setCurrentPage((p) => Math.max(0, p - 1))} disabled={currentPage === 0} title="Previous Page" aria-label="Previous Page">
              ←
            </button>
            <button
              onClick={() => setCurrentPage((p) => Math.min(pagesHiRes.length - 1, p + 1))}
              disabled={currentPage >= pagesHiRes.length - 1}
              title="Next Page"
              aria-label="Next Page"
            >
              →
            </button>
            <button
              onClick={() => setCurrentPage(pagesHiRes.length - 1)}
              disabled={currentPage >= pagesHiRes.length - 1}
              title="Last Page"
              aria-label="Last Page"
            >
              »
            </button>
            <button onClick={() => { setFitWidth(false); setZoom((z) => Math.max(0.5, +(z - 0.2).toFixed(1))); }}>-</button>
            <button onClick={() => setFitWidth((f) => !f)} style={{ background: fitWidth ? "#2b528c" : undefined }}>
              {fitWidth ? "Fit" : `${Math.round(zoom * 100)}%`}
            </button>
            <button onClick={() => { setFitWidth(false); setZoom((z) => Math.min(2.5, +(z + 0.2).toFixed(1))); }}>+</button>
            <ShareViewMenu
              slotId={slotId}
              path={filePath}
              iconOnly
              disabled={!bytes || pagesHiRes.length === 0}
              getOutView={() => ({ title: filePath ? baseName(filePath) : "PDF", html: buildPdfShareHtml() })}
              onStarted={() => {
                setFullView(true);
              }}
            />
            <button onClick={() => setFullView(false)}>Exit Full View</button>
          </div>
        </div>
        <div
          onScroll={(e) => handleStageScroll(e.currentTarget)}
          style={{
            flex: 1,
            minHeight: 0,
            overflow: "auto",
            display: "flex",
            alignItems: fitWidth ? "center" : "flex-start",
            justifyContent: "center",
            padding: 8,
          }}
        >
          {pagesHiRes[currentPage] && (
            <img
              src={pagesHiRes[currentPage]}
              alt={`Page ${currentPage + 1}`}
              style={
                fitWidth
                  ? { maxWidth: "100%", maxHeight: "100%", objectFit: "contain", background: "#fff", borderRadius: 4 }
                  : { width: `${Math.round(zoom * 100)}%`, background: "#fff", borderRadius: 4 }
              }
            />
          )}
        </div>
      </div>
    );
  }

  return (
    <div style={{ display: "flex", flexDirection: "column", height: "100%", gap: 10 }}>
      <div style={{ display: "flex", gap: 6, flexWrap: "wrap", alignItems: "center", flexShrink: 0 }}>
        <button onClick={openPdf} disabled={busy} title="Open PDF" aria-label="Open PDF" style={iconBtnStyle}>
          <Icon>
            <path d="M22 19a2 2 0 0 1-2 2H4a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h5l2 3h9a2 2 0 0 1 2 2z" />
          </Icon>
        </button>
        <button onClick={() => void importOffice()} disabled={busy} title="Import DOCX / PPTX as PDF" aria-label="Import DOCX or PPTX" style={iconBtnStyle}>
          <Icon>
            <path d="M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4" />
            <polyline points="7 10 12 15 17 10" />
            <line x1="12" y1="15" x2="12" y2="3" />
          </Icon>
        </button>
        <button onClick={save} disabled={busy || !bytes} title="Save" aria-label="Save" style={iconBtnStyle}>
          <Icon>
            <path d="M19 21H5a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h11l5 5v11a2 2 0 0 1-2 2z" />
            <polyline points="17 21 17 13 7 13 7 21" />
            <polyline points="7 3 7 8 15 8" />
          </Icon>
        </button>
        <button onClick={saveAs} disabled={busy || !bytes} title="Save As" aria-label="Save As" style={iconBtnStyle}>
          <Icon>
            <path d="M14 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8z" />
            <polyline points="14 2 14 8 20 8" />
            <path d="M12 18v-6" />
            <path d="m9 15 3 3 3-3" />
          </Icon>
        </button>
        <button onClick={addBlankPage} disabled={busy || !bytes} title="Add blank page" aria-label="Add blank page" style={iconBtnStyle}>
          <Icon>
            <path d="M14 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8z" />
            <polyline points="14 2 14 8 20 8" />
            <line x1="12" y1="18" x2="12" y2="12" />
            <line x1="9" y1="15" x2="15" y2="15" />
          </Icon>
        </button>
        <button onClick={mergeWith} disabled={busy || !bytes} title="Merge PDF…" aria-label="Merge PDF" style={iconBtnStyle}>
          <Icon>
            <rect x="8" y="2" width="12" height="14" rx="2" />
            <path d="M4 8v12a2 2 0 0 0 2 2h10" />
          </Icon>
        </button>
        <span style={{ width: 1, height: 20, background: "var(--x-l4)" }} />
        <button onClick={rotateSelected} disabled={busy || selected === null} title="Rotate page 90°" aria-label="Rotate page" style={iconBtnStyle}>
          <Icon>
            <path d="M21 12a9 9 0 1 1-3-6.7L21 8" />
            <polyline points="21 3 21 8 16 8" />
          </Icon>
        </button>
        <button onClick={() => moveSelected(-1)} disabled={busy || selected === null} title="Move page up" aria-label="Move page up" style={iconBtnStyle}>
          <Icon>
            <line x1="12" y1="19" x2="12" y2="5" />
            <polyline points="5 12 12 5 19 12" />
          </Icon>
        </button>
        <button onClick={() => moveSelected(1)} disabled={busy || selected === null} title="Move page down" aria-label="Move page down" style={iconBtnStyle}>
          <Icon>
            <line x1="12" y1="5" x2="12" y2="19" />
            <polyline points="19 12 12 19 5 12" />
          </Icon>
        </button>
        <button onClick={deleteSelected} disabled={busy || selected === null} title="Delete page" aria-label="Delete page" style={iconBtnStyle}>
          <Icon>
            <polyline points="3 6 5 6 21 6" />
            <path d="M19 6l-1 14a2 2 0 0 1-2 2H8a2 2 0 0 1-2-2L5 6" />
            <path d="M10 11v6" />
            <path d="M14 11v6" />
            <path d="M9 6V4a1 1 0 0 1 1-1h4a1 1 0 0 1 1 1v2" />
          </Icon>
        </button>
        <span style={{ width: 1, height: 20, background: "var(--x-l4)" }} />
        <button
          onClick={() => setViewMode("single")}
          disabled={!bytes}
          style={{ ...iconBtnStyle, background: viewMode === "single" ? "#2b528c" : undefined }}
          title="Single page view"
          aria-label="Single page view"
        >
          <Icon>
            <rect x="5" y="3" width="14" height="18" rx="2" />
          </Icon>
        </button>
        <button
          onClick={() => setViewMode("grid")}
          disabled={!bytes}
          style={{ ...iconBtnStyle, background: viewMode === "grid" ? "#2b528c" : undefined }}
          title="Thumbnail grid (for organizing pages)"
          aria-label="Grid view"
        >
          <Icon>
            <rect x="3" y="3" width="7" height="7" rx="1" />
            <rect x="14" y="3" width="7" height="7" rx="1" />
            <rect x="3" y="14" width="7" height="7" rx="1" />
            <rect x="14" y="14" width="7" height="7" rx="1" />
          </Icon>
        </button>
        <button
          onClick={() => setFullView(true)}
          disabled={!bytes || pagesHiRes.length === 0}
          title="Full View (fill App-In window; use ← / → to switch pages)"
          aria-label="Full View"
          style={iconBtnStyle}
        >
          <Icon>
            <polyline points="15 3 21 3 21 9" />
            <polyline points="9 21 3 21 3 15" />
            <line x1="21" y1="3" x2="14" y2="10" />
            <line x1="3" y1="21" x2="10" y2="14" />
          </Icon>
        </button>
        <ShareViewMenu
          slotId={slotId}
          path={filePath}
          iconOnly
          disabled={!bytes || pagesHiRes.length === 0}
          getOutView={() => ({ title: filePath ? baseName(filePath) : "PDF", html: buildPdfShareHtml() })}
          onStarted={() => {
            setFullView(true);
          }}
        />
        {viewMode !== "grid" && bytes && (
          <>
            <button onClick={() => { setFitWidth(false); setZoom((z) => Math.max(0.5, +(z - 0.2).toFixed(1))); }}>-</button>
            <button onClick={() => setFitWidth((f) => !f)} style={{ background: fitWidth ? "#2b528c" : undefined }}>
              {fitWidth ? "Fit" : `${Math.round(zoom * 100)}%`}
            </button>
            <button onClick={() => { setFitWidth(false); setZoom((z) => Math.min(2.5, +(z + 0.2).toFixed(1))); }}>+</button>
          </>
        )}
        {viewMode === "single" && pagesHiRes.length > 0 && (
          <>
            <button onClick={() => setCurrentPage(0)} disabled={currentPage === 0} title="First Page" aria-label="First Page">«</button>
            <button onClick={() => setCurrentPage((p) => Math.max(0, p - 1))} disabled={currentPage === 0} title="Previous Page" aria-label="Previous Page">←</button>
            <span style={{ fontSize: 12, alignSelf: "center", color: "var(--x-text)" }}>
              {currentPage + 1} / {pagesHiRes.length}
            </span>
            <button onClick={() => setCurrentPage((p) => Math.min(pagesHiRes.length - 1, p + 1))} disabled={currentPage >= pagesHiRes.length - 1} title="Next Page" aria-label="Next Page">→</button>
            <button onClick={() => setCurrentPage(pagesHiRes.length - 1)} disabled={currentPage >= pagesHiRes.length - 1} title="Last Page" aria-label="Last Page">»</button>
          </>
        )}
      </div>

      {status && <p style={{ fontSize: 12, color: "var(--x-success)", flexShrink: 0, margin: 0 }}>{status}</p>}

      {!bytes && <p style={{ color: "var(--x-muted)" }}>Open a PDF to view or edit it.</p>}

      {viewMode === "grid" ? (
        <div style={{ flex: 1, minHeight: 0, overflow: "auto", display: "flex", flexWrap: "wrap", gap: 10, alignContent: "flex-start" }}>
          {thumbs.map((src, i) => (
            <div
              key={i}
              onClick={() => setSelected(i)}
              onDoubleClick={() => {
                setCurrentPage(i);
                setViewMode("single");
              }}
              title="Click to select, double-click to read"
              style={{
                cursor: "pointer",
                border: selected === i ? "2px solid #2b6cb0" : "2px solid transparent",
                borderRadius: 6,
                padding: 4,
                background: "var(--x-l1)",
              }}
            >
              <img src={src} alt={`Page ${i + 1}`} style={{ display: "block", maxWidth: 140 }} />
              <div style={{ textAlign: "center", fontSize: 11, color: "var(--x-text-2)" }}>{i + 1}</div>
            </div>
          ))}
        </div>
      ) : (
        <div
          onScroll={(e) => handleStageScroll(e.currentTarget)}
          style={{ flex: 1, minHeight: 0, overflow: "auto", display: "flex", flexDirection: "column", alignItems: "center", padding: 8, background: "var(--x-l0)", borderRadius: 6 }}
        >
          {pagesHiRes[currentPage] && (
            <img
              src={pagesHiRes[currentPage]}
              alt={`Page ${currentPage + 1}`}
              style={{
                display: "block",
                width: fitWidth ? "100%" : `${Math.round(zoom * 100)}%`,
                maxWidth: fitWidth ? 900 : "none",
                background: "#fff",
                borderRadius: 4,
              }}
            />
          )}
        </div>
      )}
    </div>
  );
}
