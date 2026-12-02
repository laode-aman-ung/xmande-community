import { PDFDocument } from "pdf-lib";
import { type PointerEvent as ReactPointerEvent, useEffect, useRef, useState } from "react";
import MarkdownText from "../components/MarkdownText";
import MobilePairingWidget from "../components/MobilePairingWidget";
import {
  type DeviceScannerInfo,
  type ScanFilterMode,
  type ScanPageSize,
  detectScanCorners,
  listDeviceScanners,
  ocrImage,
  processScanImage,
  scanFromDevice,
} from "../lib/api";

type Corner = [number, number];

interface ScannedPage {
  id: string;
  rawDataUrl: string;
  processedDataUrl: string;
  corners: Corner[];
  rotateDeg: number;
  filterMode: ScanFilterMode;
  dpi: number;
  pageSize: ScanPageSize;
  autoDetected: boolean;
}

const DEFAULT_CORNERS: Corner[] = [
  [0, 0],
  [1, 0],
  [1, 1],
  [0, 1],
];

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

export default function ScannerView() {
  const [status, setStatus] = useState<string | null>(null);
  const [pages, setPages] = useState<ScannedPage[]>([]);
  const [selectedIndex, setSelectedIndex] = useState(0);
  const [busy, setBusy] = useState(false);
  const [ocrText, setOcrText] = useState<string | null>(null);
  const [hwScanners, setHwScanners] = useState<DeviceScannerInfo[] | null>(null);
  const [selectedScanner, setSelectedScanner] = useState<string>("");

  const [defaultFilter, setDefaultFilter] = useState<ScanFilterMode>("clean_color");
  const [dpi, setDpi] = useState<number>(200);
  const [pageSize, setPageSize] = useState<ScanPageSize>("a4");

  const [cropMode, setCropMode] = useState(false);
  const [draftCorners, setDraftCorners] = useState<Corner[]>(DEFAULT_CORNERS);
  const dragIdxRef = useRef<number | null>(null);
  const cropImgRef = useRef<HTMLImageElement | null>(null);

  async function refreshHwScanners() {
    try {
      const list = await listDeviceScanners();
      setHwScanners(list);
      if (list.length > 0 && !list.some((s) => s.device_id === selectedScanner)) {
        setSelectedScanner(list[0].device_id);
      }
    } catch {
      setHwScanners([]);
    }
  }

  useEffect(() => {
    void refreshHwScanners();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const currentPage = pages[selectedIndex] ?? null;

  async function ingestRawPage(rawDataUrl: string, sourceLabel: string) {
    setBusy(true);
    setStatus(`Memproses ${sourceLabel}…`);
    try {
      let corners: Corner[] = DEFAULT_CORNERS;
      let autoDetected = false;
      try {
        const detected = await detectScanCorners(rawDataUrl);
        if (detected.corners.length === 4) {
          corners = detected.corners;
          autoDetected = detected.detected;
        }
      } catch {
        // Fallback to full frame if detection fails
      }

      let processedDataUrl = rawDataUrl;
      try {
        const proc = await processScanImage({
          data_url: rawDataUrl,
          corners,
          rotate_deg: 0,
          filter_mode: defaultFilter,
          dpi,
          page_size: pageSize,
        });
        processedDataUrl = proc.data_url;
      } catch {
        // Fallback to raw if processing fails
      }

      const nextPage: ScannedPage = {
        id: crypto.randomUUID(),
        rawDataUrl,
        processedDataUrl,
        corners,
        rotateDeg: 0,
        filterMode: defaultFilter,
        dpi,
        pageSize,
        autoDetected,
      };
      setPages((prev) => {
        const updated = [...prev, nextPage];
        setSelectedIndex(updated.length - 1);
        return updated;
      });
      setCropMode(false);
      setStatus(
        `${sourceLabel} siap${autoDetected ? " (crop otomatis diterapkan)" : ""}.`,
      );
    } finally {
      setBusy(false);
    }
  }

  async function reprocessPage(
    idx: number,
    patch: Partial<Pick<ScannedPage, "corners" | "rotateDeg" | "filterMode" | "dpi" | "pageSize">>,
  ) {
    const target = pages[idx];
    if (!target) return;
    const nextCorners = patch.corners ?? target.corners;
    const nextRotate = patch.rotateDeg ?? target.rotateDeg;
    const nextFilter = patch.filterMode ?? target.filterMode;
    const nextDpi = patch.dpi ?? dpi;
    const nextPageSize = patch.pageSize ?? pageSize;

    setBusy(true);
    setStatus("Memperbarui dokumen…");
    try {
      const proc = await processScanImage({
        data_url: target.rawDataUrl,
        corners: nextCorners,
        rotate_deg: nextRotate,
        filter_mode: nextFilter,
        dpi: nextDpi,
        page_size: nextPageSize,
      });
      setPages((prev) =>
        prev.map((p, i) =>
          i === idx
            ? {
                ...p,
                corners: nextCorners,
                rotateDeg: nextRotate,
                filterMode: nextFilter,
                dpi: nextDpi,
                pageSize: nextPageSize,
                processedDataUrl: proc.data_url,
              }
            : p,
        ),
      );
      setStatus(`Halaman ${idx + 1} diperbarui (${proc.width}×${proc.height} px).`);
    } catch (err) {
      setStatus(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(false);
    }
  }

  async function scanFromHardware() {
    setBusy(true);
    setStatus("Scanning…");
    try {
      const res = await scanFromDevice(selectedScanner || null, false);
      await ingestRawPage(res.data_url, res.filename);
    } catch (err) {
      setStatus(err instanceof Error ? err.message : String(err));
      setBusy(false);
    }
  }

  async function extractText() {
    setBusy(true);
    try {
      const parts: string[] = [];
      for (const [i, page] of pages.entries()) {
        const blob = await (await fetch(page.processedDataUrl)).blob();
        const text = await ocrImage(blob);
        parts.push(pages.length > 1 ? `--- Page ${i + 1} ---\n${text}` : text);
      }
      setOcrText(parts.join("\n\n").trim() || "(No text found.)");
    } catch (err) {
      setOcrText(`OCR failed: ${err instanceof Error ? err.message : String(err)}`);
    } finally {
      setBusy(false);
    }
  }

  function removePage(index: number) {
    setPages((prev) => {
      const next = prev.filter((_, i) => i !== index);
      setSelectedIndex((cur) => Math.max(0, Math.min(cur, next.length - 1)));
      return next;
    });
    setCropMode(false);
  }

  function movePage(index: number, direction: -1 | 1) {
    setPages((prev) => {
      const next = [...prev];
      const target = index + direction;
      if (target < 0 || target >= next.length) return prev;
      [next[index], next[target]] = [next[target], next[index]];
      setSelectedIndex(target);
      return next;
    });
  }

  async function saveAsPdf() {
    if (pages.length === 0) return;
    setBusy(true);
    setStatus("Menyusun PDF…");
    try {
      // Ensure every page reflects the currently selected DPI and Page Size
      const prepared: ScannedPage[] = [];
      for (const p of pages) {
        if (p.dpi !== dpi || p.pageSize !== pageSize) {
          const proc = await processScanImage({
            data_url: p.rawDataUrl,
            corners: p.corners,
            rotate_deg: p.rotateDeg,
            filter_mode: p.filterMode,
            dpi,
            page_size: pageSize,
          });
          prepared.push({ ...p, dpi, pageSize, processedDataUrl: proc.data_url });
        } else {
          prepared.push(p);
        }
      }
      setPages(prepared);

      const doc = await PDFDocument.create();
      for (const p of prepared) {
        const dataUrl = p.processedDataUrl;
        const base64 = dataUrl.split(",")[1] ?? "";
        const bytes = base64ToBytes(base64);
        const img = dataUrl.startsWith("data:image/png") ? await doc.embedPng(bytes) : await doc.embedJpg(bytes);
        const ptScale = 72 / dpi;
        const page = doc.addPage([img.width * ptScale, img.height * ptScale]);
        page.drawImage(img, { x: 0, y: 0, width: img.width * ptScale, height: img.height * ptScale });
      }
      const pdfBytes = await doc.save();
      const saved = await window.xone.saveFile(
        `scan-${Date.now()}.pdf`,
        `data:application/pdf;base64,${bytesToBase64(pdfBytes)}`,
      );
      if (saved) setStatus(`Saved to ${saved}`);
    } catch (err) {
      setStatus(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(false);
    }
  }

  function updateCornerFromPointer(e: ReactPointerEvent<SVGSVGElement>) {
    const idx = dragIdxRef.current;
    const imgEl = cropImgRef.current;
    if (idx === null || !imgEl) return;
    const rect = imgEl.getBoundingClientRect();
    if (rect.width <= 0 || rect.height <= 0) return;
    const nx = Math.max(0, Math.min(1, (e.clientX - rect.left) / rect.width));
    const ny = Math.max(0, Math.min(1, (e.clientY - rect.top) / rect.height));
    setDraftCorners((prev) => prev.map((c, i) => (i === idx ? [Number(nx.toFixed(4)), Number(ny.toFixed(4))] : c)));
  }

  const scanners = hwScanners ?? [];

  return (
    <div style={{ display: "flex", gap: 16, height: "100%" }}>
      <div style={{ flex: 1.4, display: "flex", flexDirection: "column", gap: 10, minWidth: 0 }}>
        <div style={{ display: "flex", gap: 8, alignItems: "center", flexWrap: "wrap", flexShrink: 0 }}>
          <select
            value={selectedScanner}
            onChange={(e) => setSelectedScanner(e.target.value)}
            style={{ flex: 1, minWidth: 150, maxWidth: 230 }}
            aria-label="Scanner device"
          >
            {hwScanners === null && <option value="">Detecting scanners…</option>}
            {hwScanners !== null && scanners.length === 0 && <option value="">No WIA scanner detected</option>}
            {scanners.map((s) => (
              <option key={s.device_id} value={s.device_id}>
                {s.name}
              </option>
            ))}
          </select>
          <button onClick={() => void refreshHwScanners()} disabled={busy} title="Refresh scanner list" aria-label="Refresh scanners">
            ↻
          </button>
          <button onClick={() => void scanFromHardware()} disabled={busy || scanners.length === 0}>
            Scan
          </button>
          <MobilePairingWidget
            mode="scan"
            onReceive={(item) => {
              void ingestRawPage(item.data_url, item.filename);
            }}
          />
        </div>

        {/* Post-processing toolbar */}
        <div
          style={{
            display: "flex",
            gap: 6,
            alignItems: "center",
            flexWrap: "wrap",
            flexShrink: 0,
            padding: "6px 8px",
            borderRadius: 8,
            background: "var(--x-l1)",
            border: "1px solid var(--x-border)",
          }}
        >
          <button
            disabled={busy || !currentPage}
            onClick={() => {
              if (!currentPage) return;
              if (!cropMode) {
                setDraftCorners(currentPage.corners);
                setCropMode(true);
              } else {
                setCropMode(false);
              }
            }}
          >
            {cropMode ? "Cancel Crop" : "Corner Crop"}
          </button>
          {cropMode && currentPage && (
            <>
              <button
                disabled={busy}
                onClick={() => {
                  setCropMode(false);
                  void reprocessPage(selectedIndex, { corners: draftCorners });
                }}
              >
                Terapkan Crop
              </button>
              <button disabled={busy} onClick={() => setDraftCorners(DEFAULT_CORNERS)}>
                Reset
              </button>
            </>
          )}
          <button
            disabled={busy || !currentPage || cropMode}
            onClick={() =>
              currentPage && void reprocessPage(selectedIndex, { rotateDeg: (currentPage.rotateDeg + 270) % 360 })
            }
            title="Putar kiri 90°"
          >
            ↺ 90°
          </button>
          <button
            disabled={busy || !currentPage || cropMode}
            onClick={() =>
              currentPage && void reprocessPage(selectedIndex, { rotateDeg: (currentPage.rotateDeg + 90) % 360 })
            }
            title="Putar kanan 90°"
          >
            ↻ 90°
          </button>
          <select
            aria-label="Filter dokumen"
            disabled={busy || cropMode}
            value={currentPage?.filterMode ?? defaultFilter}
            onChange={(e) => {
              const nextFilter = e.target.value as ScanFilterMode;
              setDefaultFilter(nextFilter);
              if (currentPage) {
                void reprocessPage(selectedIndex, { filterMode: nextFilter });
              }
            }}
          >
            <option value="clean_color">Clean Color</option>
            <option value="original">Original</option>
            <option value="grayscale">Grayscale</option>
            <option value="bw">B&amp;W (Teks Tajam)</option>
          </select>
          <select
            aria-label="Resolusi DPI"
            disabled={busy || cropMode}
            value={dpi}
            onChange={(e) => {
              const nextDpi = Number(e.target.value);
              setDpi(nextDpi);
              if (currentPage) {
                void reprocessPage(selectedIndex, { dpi: nextDpi });
              }
            }}
          >
            <option value={150}>150 DPI (Ringan)</option>
            <option value={200}>200 DPI (Standar)</option>
            <option value={300}>300 DPI (Tinggi)</option>
          </select>
          <select
            aria-label="Ukuran halaman"
            disabled={busy || cropMode}
            value={pageSize}
            onChange={(e) => {
              const nextSize = e.target.value as ScanPageSize;
              setPageSize(nextSize);
              if (currentPage) {
                void reprocessPage(selectedIndex, { pageSize: nextSize });
              }
            }}
          >
            <option value="a4">A4</option>
            <option value="letter">Letter</option>
            <option value="auto">Auto</option>
          </select>
        </div>

        <div
          style={{
            flex: 1,
            minHeight: 0,
            background: "var(--x-l0)",
            borderRadius: 8,
            display: "flex",
            alignItems: "center",
            justifyContent: "center",
            overflow: "auto",
            padding: 12,
          }}
        >
          {currentPage ? (
            cropMode ? (
              <div style={{ position: "relative", display: "inline-block", maxWidth: "100%", maxHeight: "100%" }}>
                <img
                  ref={cropImgRef}
                  src={currentPage.rawDataUrl}
                  alt="Crop corners"
                  style={{ maxWidth: "100%", maxHeight: "62vh", display: "block", userSelect: "none" }}
                />
                <svg
                  viewBox="0 0 100 100"
                  preserveAspectRatio="none"
                  style={{ position: "absolute", inset: 0, width: "100%", height: "100%", touchAction: "none" }}
                  onPointerMove={updateCornerFromPointer}
                  onPointerUp={() => {
                    dragIdxRef.current = null;
                  }}
                  onPointerLeave={() => {
                    dragIdxRef.current = null;
                  }}
                >
                  <polygon
                    points={draftCorners.map(([x, y]) => `${x * 100},${y * 100}`).join(" ")}
                    fill="rgba(74, 144, 226, 0.18)"
                    stroke="#4a90e2"
                    strokeWidth="0.6"
                  />
                  {draftCorners.map(([x, y], idx) => (
                    <circle
                      key={idx}
                      cx={x * 100}
                      cy={y * 100}
                      r={2.4}
                      fill="#ffffff"
                      stroke="#4a90e2"
                      strokeWidth="0.8"
                      style={{ cursor: "grab" }}
                      onPointerDown={(e) => {
                        e.stopPropagation();
                        dragIdxRef.current = idx;
                        (e.currentTarget as Element).setPointerCapture?.(e.pointerId);
                      }}
                    />
                  ))}
                </svg>
              </div>
            ) : (
              <img
                src={currentPage.processedDataUrl}
                alt={`Page ${selectedIndex + 1}`}
                style={{ maxWidth: "100%", maxHeight: "100%", objectFit: "contain", borderRadius: 4 }}
              />
            )
          ) : (
            <span style={{ fontSize: 13, color: "var(--x-muted)", textAlign: "center", maxWidth: 340 }}>
              {hwScanners === null
                ? "Detecting connected WIA scanners…"
                : scanners.length > 0
                  ? `Ready to scan from ${scanners.find((s) => s.device_id === selectedScanner)?.name ?? scanners[0].name}.`
                  : "No WIA scanner detected. Make sure your scanner's WIA driver is installed and online, or scan via Pair HP via QR."}
            </span>
          )}
        </div>
      </div>

      <div style={{ flex: 0.9, minWidth: 220, display: "flex", flexDirection: "column", gap: 10 }}>
        <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", gap: 8 }}>
          <strong>Pages ({pages.length})</strong>
          <span style={{ display: "flex", gap: 6 }}>
            <button onClick={extractText} disabled={busy || pages.length === 0} title="Extract text (offline OCR)">
              Extract text
            </button>
            <button onClick={saveAsPdf} disabled={busy || pages.length === 0}>
              Save as PDF
            </button>
          </span>
        </div>

        {status && <p style={{ fontSize: 12, color: "var(--x-success)", margin: 0 }}>{status}</p>}

        {ocrText && (
          <div style={{ background: "var(--x-l2)", padding: 10, borderRadius: 6, maxHeight: 160, overflow: "auto", fontSize: 12 }}>
            <MarkdownText text={ocrText} />
          </div>
        )}

        <div style={{ flex: 1, overflow: "auto", display: "flex", flexDirection: "column", gap: 8 }}>
          {pages.map((p, i) => {
            const active = i === selectedIndex;
            return (
              <div
                key={p.id}
                onClick={() => {
                  setSelectedIndex(i);
                  setCropMode(false);
                }}
                style={{
                  display: "flex",
                  gap: 8,
                  alignItems: "center",
                  background: active ? "var(--x-l2)" : "var(--x-l1)",
                  border: active ? "1px solid var(--x-info)" : "1px solid transparent",
                  padding: 6,
                  borderRadius: 6,
                  cursor: "pointer",
                }}
              >
                <img
                  src={p.processedDataUrl}
                  alt={`Page ${i + 1}`}
                  style={{ width: 64, height: 84, objectFit: "cover", borderRadius: 4 }}
                />
                <div style={{ flex: 1, minWidth: 0 }}>
                  <div style={{ fontSize: 12, fontWeight: 600 }}>Page {i + 1}</div>
                  <div style={{ fontSize: 11, color: "var(--x-text-2)" }}>
                    {p.filterMode} · {p.dpi} DPI
                  </div>
                </div>
                <button
                  onClick={(e) => {
                    e.stopPropagation();
                    movePage(i, -1);
                  }}
                  disabled={i === 0}
                  aria-label="Move page up"
                >
                  ↑
                </button>
                <button
                  onClick={(e) => {
                    e.stopPropagation();
                    movePage(i, 1);
                  }}
                  disabled={i === pages.length - 1}
                  aria-label="Move page down"
                >
                  ↓
                </button>
                <button
                  onClick={(e) => {
                    e.stopPropagation();
                    removePage(i);
                  }}
                  aria-label="Remove page"
                >
                  ×
                </button>
              </div>
            );
          })}
        </div>
      </div>
    </div>
  );
}
