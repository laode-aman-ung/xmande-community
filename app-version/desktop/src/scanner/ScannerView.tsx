import { PDFDocument, StandardFonts } from "pdf-lib";
import { type DragEvent, type PointerEvent as ReactPointerEvent, useEffect, useRef, useState } from "react";
import MarkdownText from "../components/MarkdownText";
import { ActuatorBoltIcon, usePhoneCompanionInbox } from "../components/MobilePairingWidget";
import {
  type DeviceScannerInfo,
  type ScanFilterMode,
  type ScanPageSize,
  detectScanCorners,
  listDeviceScanners,
  ocrImage,
  processScanImage,
  scanFromDevice,
  triggerMobileCapture,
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

function readFileAsDataUrl(file: File): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result || ""));
    reader.onerror = () => reject(new Error(`Failed to read ${file.name}`));
    reader.readAsDataURL(file);
  });
}

const iconBtnStyle = { display: "inline-flex", alignItems: "center", justifyContent: "center", padding: "6px 8px" } as const;

function SvgIcon({ path, size = 16 }: { path: string; size?: number }) {
  return (
    <svg width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      <path d={path} />
    </svg>
  );
}

export default function ScannerView() {
  const [, setStatus] = useState<string | null>(null);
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
  const [showOriginal, setShowOriginal] = useState(false);
  const [captureSource, setCaptureSource] = useState<string>("");
  const [webcams, setWebcams] = useState<MediaDeviceInfo[]>([]);
  const [pageMenu, setPageMenu] = useState<{ x: number; y: number; index: number } | null>(null);

  const phone = usePhoneCompanionInbox("scan", (item) => {
    const isMlKit = item.filename.includes("_mlkit_");
    void ingestRawPage(item.data_url, item.filename, { alreadyEnhanced: isMlKit });
  });
  const [draftCorners, setDraftCorners] = useState<Corner[]>(DEFAULT_CORNERS);
  const dragIdxRef = useRef<number | null>(null);
  const cropImgRef = useRef<HTMLImageElement | null>(null);
  const fileInputRef = useRef<HTMLInputElement | null>(null);

  // Live webcam document scanner state
  const [cameraOpen, setCameraOpen] = useState(false);
  const [liveCorners, setLiveCorners] = useState<Corner[] | null>(null);
  const videoRef = useRef<HTMLVideoElement | null>(null);
  const streamRef = useRef<MediaStream | null>(null);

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
    const refreshWebcams = async () => {
      if (!navigator.mediaDevices?.enumerateDevices) return;
      try {
        const all = await navigator.mediaDevices.enumerateDevices();
        setWebcams(all.filter((d) => d.kind === "videoinput"));
      } catch {
        setWebcams([]);
      }
    };
    void refreshWebcams();
    navigator.mediaDevices?.addEventListener?.("devicechange", refreshWebcams);
    return () => {
      navigator.mediaDevices?.removeEventListener?.("devicechange", refreshWebcams);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  function stopCamera() {
    if (streamRef.current) {
      streamRef.current.getTracks().forEach((t) => t.stop());
      streamRef.current = null;
    }
    setCameraOpen(false);
    setLiveCorners(null);
  }

  async function startCamera(targetDeviceId?: string) {
    try {
      stopCamera();
      const stream = await navigator.mediaDevices.getUserMedia({
        video: targetDeviceId
          ? { deviceId: { exact: targetDeviceId }, width: { ideal: 1920 }, height: { ideal: 1080 } }
          : { facingMode: "environment", width: { ideal: 1920 }, height: { ideal: 1080 } },
        audio: false,
      });
      streamRef.current = stream;
      setCameraOpen(true);
      setCropMode(false);
      setShowOriginal(false);
      setStatus("Camera ready. Align document inside the frame and click Capture & Scan.");
      if (navigator.mediaDevices?.enumerateDevices) {
        const all = await navigator.mediaDevices.enumerateDevices();
        setWebcams(all.filter((d) => d.kind === "videoinput"));
      }
    } catch (err) {
      setStatus(`Camera unavailable: ${err instanceof Error ? err.message : String(err)}`);
    }
  }

  useEffect(() => {
    if (!cameraOpen || !videoRef.current || !streamRef.current) return;
    videoRef.current.srcObject = streamRef.current;
  }, [cameraOpen]);

  useEffect(() => {
    if (pages.length <= 1) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key !== "ArrowUp" && e.key !== "ArrowDown") return;
      if (e.altKey || e.ctrlKey || e.metaKey) return;
      const target = e.target as HTMLElement | null;
      const tag = target?.tagName;
      if (tag === "INPUT" || tag === "TEXTAREA" || tag === "SELECT" || target?.isContentEditable) return;
      e.preventDefault();
      setSelectedIndex((prev) =>
        e.key === "ArrowUp" ? Math.max(0, prev - 1) : Math.min(pages.length - 1, prev + 1),
      );
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [pages.length]);

  useEffect(() => {
    if (!cameraOpen) return;
    let cancelled = false;
    let inFlight = false;
    const timer = window.setInterval(async () => {
      if (cancelled || inFlight) return;
      const v = videoRef.current;
      if (!v || v.videoWidth === 0 || v.videoHeight === 0) return;
      inFlight = true;
      try {
        const snapW = 480;
        const snapH = Math.max(1, Math.round((v.videoHeight / v.videoWidth) * snapW));
        const canvas = document.createElement("canvas");
        canvas.width = snapW;
        canvas.height = snapH;
        const ctx = canvas.getContext("2d");
        if (!ctx) return;
        ctx.drawImage(v, 0, 0, snapW, snapH);
        const dataUrl = canvas.toDataURL("image/jpeg", 0.7);
        const detected = await detectScanCorners(dataUrl);
        if (!cancelled) {
          setLiveCorners(detected.detected && detected.corners.length === 4 ? detected.corners : null);
        }
      } catch {
        // Ignore transient frame detection errors
      } finally {
        inFlight = false;
      }
    }, 900);
    return () => {
      cancelled = true;
      window.clearInterval(timer);
    };
  }, [cameraOpen]);

  useEffect(() => {
    return () => {
      if (streamRef.current) {
        streamRef.current.getTracks().forEach((t) => t.stop());
      }
    };
  }, []);

  async function captureFromCamera() {
    const v = videoRef.current;
    if (!v || v.videoWidth === 0 || v.videoHeight === 0) return;
    const canvas = document.createElement("canvas");
    canvas.width = v.videoWidth;
    canvas.height = v.videoHeight;
    const ctx = canvas.getContext("2d");
    if (!ctx) return;
    ctx.drawImage(v, 0, 0, v.videoWidth, v.videoHeight);
    const dataUrl = canvas.toDataURL("image/jpeg", 0.95);
    stopCamera();
    await ingestRawPage(dataUrl, "Camera Capture");
  }

  const currentPage = pages[selectedIndex] ?? null;

  async function ingestRawPage(
    rawDataUrl: string,
    sourceLabel: string,
    options?: { alreadyEnhanced?: boolean },
  ) {
    const alreadyEnhanced = Boolean(options?.alreadyEnhanced);
    setBusy(true);
    setStatus(`Processing ${sourceLabel}…`);
    try {
      let corners: Corner[] = DEFAULT_CORNERS;
      let autoDetected = alreadyEnhanced;
      if (!alreadyEnhanced) {
        try {
          const detected = await detectScanCorners(rawDataUrl);
          if (detected.corners.length === 4) {
            corners = detected.corners;
            autoDetected = detected.detected;
          }
        } catch {
          // Fallback to full frame if detection fails
        }
      }

      let processedDataUrl = rawDataUrl;
      const appliedFilter: ScanFilterMode = alreadyEnhanced ? "original" : defaultFilter;
      if (!alreadyEnhanced) {
        try {
          const proc = await processScanImage({
            data_url: rawDataUrl,
            corners,
            rotate_deg: 0,
            filter_mode: appliedFilter,
            dpi,
            page_size: pageSize,
          });
          processedDataUrl = proc.data_url;
        } catch {
          // Fallback to raw if processing fails
        }
      }

      const nextPage: ScannedPage = {
        id: crypto.randomUUID(),
        rawDataUrl,
        processedDataUrl,
        corners,
        rotateDeg: 0,
        filterMode: appliedFilter,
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
      setShowOriginal(false);
      setStatus(
        alreadyEnhanced
          ? `${sourceLabel} ready (Google ML Kit).`
          : `${sourceLabel} ready${autoDetected ? " (auto-cropped & enhanced)" : " (enhanced)"}.`,
      );
    } finally {
      setBusy(false);
    }
  }

  async function importFiles(files: FileList | File[]) {
    const imgs = Array.from(files).filter((f) => f.type.startsWith("image/"));
    if (imgs.length === 0) {
      setStatus("Please select image files (JPG, PNG, WebP).");
      return;
    }
    for (const f of imgs) {
      const dataUrl = await readFileAsDataUrl(f);
      await ingestRawPage(dataUrl, f.name);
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
    setStatus("Updating document…");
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
      setStatus(`Page ${idx + 1} updated (${proc.width}×${proc.height} px).`);
    } catch (err) {
      setStatus(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(false);
    }
  }

  async function autoCropCurrentPage() {
    if (!currentPage) return;
    setBusy(true);
    setStatus("Detecting document edges…");
    try {
      const detected = await detectScanCorners(currentPage.rawDataUrl);
      if (detected.detected && detected.corners.length === 4) {
        await reprocessPage(selectedIndex, { corners: detected.corners });
      } else {
        setStatus("No clear document border detected — use Corner Crop to adjust manually.");
      }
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

  useEffect(() => {
    if (!pageMenu) return;
    const close = () => setPageMenu(null);
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") setPageMenu(null);
    };
    window.addEventListener("mousedown", close);
    window.addEventListener("keydown", onKey);
    return () => {
      window.removeEventListener("mousedown", close);
      window.removeEventListener("keydown", onKey);
    };
  }, [pageMenu]);

  async function saveAsImage() {
    const target = pages[selectedIndex];
    if (!target) return;
    setBusy(true);
    setStatus("Saving JPEG image…");
    try {
      let dataUrl = target.processedDataUrl;
      if (target.dpi !== dpi || target.pageSize !== pageSize) {
        const proc = await processScanImage({
          data_url: target.rawDataUrl,
          corners: target.corners,
          rotate_deg: target.rotateDeg,
          filter_mode: target.filterMode,
          dpi,
          page_size: pageSize,
        });
        dataUrl = proc.data_url;
      }
      const saved = await window.xone.saveFile(`scan-${Date.now()}.jpg`, dataUrl);
      if (saved) setStatus(`Saved image to ${saved}`);
    } catch (err) {
      setStatus(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(false);
    }
  }

  async function saveAsPdf() {
    if (pages.length === 0) return;
    setBusy(true);
    setStatus("Building Searchable PDF (OCR)…");
    try {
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
      const font = await doc.embedFont(StandardFonts.Helvetica);
      for (const p of prepared) {
        const dataUrl = p.processedDataUrl;
        const base64 = dataUrl.split(",")[1] ?? "";
        const bytes = base64ToBytes(base64);
        const img = dataUrl.startsWith("data:image/png") ? await doc.embedPng(bytes) : await doc.embedJpg(bytes);
        const ptScale = 72 / dpi;
        const pageW = img.width * ptScale;
        const pageH = img.height * ptScale;
        const page = doc.addPage([pageW, pageH]);
        page.drawImage(img, { x: 0, y: 0, width: pageW, height: pageH });

        try {
          const blob = await (await fetch(dataUrl)).blob();
          const rawText = (await ocrImage(blob)).replace(/[^\x20-\x7E\xA0-\xFF\n]/g, " ");
          const lines = rawText.split(/\r?\n/).map((l) => l.trim()).filter(Boolean);
          if (lines.length > 0) {
            const lineH = Math.max(8, (pageH - 48) / Math.max(lines.length, 1));
            const fontSize = Math.min(11, Math.max(6, lineH * 0.7));
            lines.forEach((line, idx) => {
              const y = Math.max(12, pageH - 24 - (idx + 1) * lineH);
              page.drawText(line, { x: 24, y, size: fontSize, font, opacity: 0 });
            });
          }
        } catch {
          // Continue without text layer if offline OCR fails for a page
        }
      }
      const pdfBytes = await doc.save();
      const saved = await window.xone.saveFile(
        `scan-${Date.now()}.pdf`,
        `data:application/pdf;base64,${bytesToBase64(pdfBytes)}`,
      );
      if (saved) setStatus(`Saved Searchable PDF to ${saved}`);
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

  function handleDrop(e: DragEvent<HTMLDivElement>) {
    e.preventDefault();
    if (e.dataTransfer.files?.length) {
      void importFiles(e.dataTransfer.files);
    }
  }

  const scanners = hwScanners ?? [];

  return (
    <div style={{ display: "flex", flexDirection: "column", gap: 10, height: "100%" }}>
      {/* Unified 3-group toolbar: Input | Edit | Output */}
      <div
        style={{
          display: "flex",
          gap: 6,
          alignItems: "center",
          flexWrap: "wrap",
          flexShrink: 0,
          padding: "6px 10px",
          borderRadius: 10,
          background: "var(--x-l1)",
          border: "1px solid var(--x-border)",
        }}
      >
        {/* Group 1: Input */}
        {(() => {
          const phoneLabel = phone.deviceName || "Phone";
          const availableOptions: Array<{ value: string; label: string }> = [
            ...webcams.map((w, i) => ({
              value: `cam:${w.deviceId}`,
              label: w.label || `Camera ${i + 1}`,
            })),
            ...scanners.map((s) => ({ value: `wia:${s.device_id}`, label: s.name })),
            ...(phone.connected ? [{ value: "phone", label: phoneLabel }] : []),
          ];
          const resolvedSource = availableOptions.some((o) => o.value === captureSource)
            ? captureSource
            : (availableOptions[0]?.value ?? "");
          return (
            <>
              <span style={{ display: "inline-flex", alignItems: "center", gap: 4 }}>
                <ActuatorBoltIcon size={14} />
                <select
                  value={resolvedSource}
                  disabled={availableOptions.length === 0}
                  onChange={(e) => {
                    const val = e.target.value;
                    setCaptureSource(val);
                    if (val.startsWith("wia:")) {
                      if (cameraOpen) stopCamera();
                      setSelectedScanner(val.slice(4));
                    } else if (val === "phone") {
                      if (cameraOpen) stopCamera();
                      setStatus(`${phoneLabel} selected — scan from your device (ML Kit / Companion) to add pages.`);
                    } else if (val.startsWith("cam:") && cameraOpen) {
                      void startCamera(val.slice(4) || undefined);
                    }
                  }}
                  style={{ maxWidth: 185 }}
                  aria-label="Select capture actuator or device"
                  title="Choose connected scanner, camera, or phone"
                >
                  {availableOptions.length === 0 ? (
                    <option value="">No device connected</option>
                  ) : (
                    availableOptions.map((o) => (
                      <option key={o.value} value={o.value}>
                        {o.label}
                      </option>
                    ))
                  )}
                </select>
              </span>
              {resolvedSource.startsWith("wia:") ? (
                <button onClick={() => void scanFromHardware()} disabled={busy} title="Scan from selected WIA scanner" aria-label="Scan from WIA scanner" style={iconBtnStyle}>
                  <SvgIcon path="M3 7V5a2 2 0 0 1 2-2h2M17 3h2a2 2 0 0 1 2 2v2M21 17v2a2 2 0 0 1-2 2h-2M7 21H5a2 2 0 0 1-2-2v-2M4 12h16" />
                </button>
              ) : resolvedSource === "phone" ? (
                <button
                  onClick={() => {
                    setStatus("Start Scan sent to phone — capture your document on the phone.");
                    void triggerMobileCapture("scan").catch((err) =>
                      setStatus(err instanceof Error ? err.message : String(err)),
                    );
                  }}
                  disabled={busy}
                  title="Start Scan on Phone"
                  aria-label="Start Scan on Phone"
                  style={iconBtnStyle}
                >
                  <SvgIcon path="M3 7V5a2 2 0 0 1 2-2h2M17 3h2a2 2 0 0 1 2 2v2M21 17v2a2 2 0 0 1-2 2h-2M7 21H5a2 2 0 0 1-2-2v-2M4 12h16" />
                </button>
              ) : resolvedSource.startsWith("cam:") ? (
                <button
                  onClick={() => (cameraOpen ? stopCamera() : void startCamera(resolvedSource.slice(4) || undefined))}
                  disabled={busy}
                  title={cameraOpen ? "Close Camera" : "Start Scan (Camera)"}
                  aria-label={cameraOpen ? "Close Camera" : "Start Scan"}
                  style={iconBtnStyle}
                >
                  <SvgIcon path={cameraOpen ? "M18 6 6 18M6 6l12 12" : "M3 7V5a2 2 0 0 1 2-2h2M17 3h2a2 2 0 0 1 2 2v2M21 17v2a2 2 0 0 1-2 2h-2M7 21H5a2 2 0 0 1-2-2v-2M4 12h16"} />
                </button>
              ) : null}
            </>
          );
        })()}
        <button
          onClick={() => void refreshHwScanners()}
          disabled={busy}
          title={scanners.length > 0 ? "Refresh WIA scanner list" : "Refresh connected scanner devices"}
          aria-label="Refresh scanners"
          style={iconBtnStyle}
        >
          <SvgIcon path="M21 12a9 9 0 1 1-2.64-6.36M21 3v6h-6" />
        </button>
        <button
          onClick={() => fileInputRef.current?.click()}
          disabled={busy}
          title="Import Image(s)"
          aria-label="Import Image"
          style={iconBtnStyle}
        >
          <SvgIcon path="M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4M17 8l-5-5-5 5M12 3v12" />
        </button>
        <input
          ref={fileInputRef}
          type="file"
          accept="image/*"
          multiple
          style={{ display: "none" }}
          onChange={(e) => {
            if (e.target.files?.length) {
              void importFiles(e.target.files);
              e.target.value = "";
            }
          }}
        />

        <span style={{ width: 1, height: 22, background: "var(--x-border)", margin: "0 2px" }} />

        {/* Group 2: Edit */}
          <button
            disabled={busy || !currentPage || cropMode || cameraOpen}
            onClick={() => void autoCropCurrentPage()}
            title="Auto-Crop & Dewarp"
            aria-label="Auto-Crop"
            style={iconBtnStyle}
          >
            <SvgIcon path="M15 4V2M15 16v-2M8 9h2M20 9h2M17.8 11.8 19 13M17.8 6.2 19 5M3 21l9-9M12.2 6.2 11 5" />
          </button>
          <button
            disabled={busy || !currentPage || cameraOpen}
            title={cropMode ? "Cancel Crop" : "Corner Crop"}
            aria-label={cropMode ? "Cancel Crop" : "Corner Crop"}
            style={iconBtnStyle}
            onClick={() => {
              if (!currentPage) return;
              if (!cropMode) {
                setDraftCorners(currentPage.corners);
                setShowOriginal(false);
                setCropMode(true);
              } else {
                setCropMode(false);
              }
            }}
          >
            <SvgIcon path={cropMode ? "M18 6 6 18M6 6l12 12" : "M6 2v14a2 2 0 0 0 2 2h14M18 22V8a2 2 0 0 0-2-2H2"} />
          </button>
          {cropMode && currentPage && (
            <>
              <button
                disabled={busy}
                title="Apply Crop"
                aria-label="Apply Crop"
                style={iconBtnStyle}
                onClick={() => {
                  setCropMode(false);
                  void reprocessPage(selectedIndex, { corners: draftCorners });
                }}
              >
                <SvgIcon path="M20 6 9 17l-5-5" />
              </button>
              <button disabled={busy} onClick={() => setDraftCorners(DEFAULT_CORNERS)} title="Reset Corners" aria-label="Reset Corners" style={iconBtnStyle}>
                <SvgIcon path="M3 12a9 9 0 1 0 3-6.7L3 8M3 3v5h5" />
              </button>
            </>
          )}
          <button
            disabled={busy || !currentPage || cropMode || cameraOpen}
            onClick={() =>
              currentPage && void reprocessPage(selectedIndex, { rotateDeg: (currentPage.rotateDeg + 270) % 360 })
            }
            title="Rotate left 90°"
            aria-label="Rotate left 90°"
            style={iconBtnStyle}
          >
            <SvgIcon path="M3 12a9 9 0 1 0 3-6.7L3 8M3 3v5h5" />
          </button>
          <button
            disabled={busy || !currentPage || cropMode || cameraOpen}
            onClick={() =>
              currentPage && void reprocessPage(selectedIndex, { rotateDeg: (currentPage.rotateDeg + 90) % 360 })
            }
            title="Rotate right 90°"
            aria-label="Rotate right 90°"
            style={iconBtnStyle}
          >
            <SvgIcon path="M21 12a9 9 0 1 1-3-6.7L21 8M21 3v5h-5" />
          </button>

          {/* Group 3: Output */}
          <span style={{ width: 1, height: 22, background: "var(--x-border)", margin: "0 2px" }} />
          <button onClick={extractText} disabled={busy || pages.length === 0} title="Extract text (offline OCR)" aria-label="Extract text (OCR)" style={iconBtnStyle}>
            <SvgIcon path="M4 7V4h16v3M9 20h6M12 4v16" />
          </button>
          <button onClick={saveAsImage} disabled={busy || !currentPage} title="Save selected page as JPEG image" aria-label="Save JPG" style={iconBtnStyle}>
            <SvgIcon path="M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4M7 10l5 5 5-5M12 15V3" />
          </button>
          <button
            onClick={saveAsPdf}
            disabled={busy || pages.length === 0}
            title="Save Searchable PDF"
            aria-label="Save PDF"
            style={{
              ...iconBtnStyle,
              background: pages.length > 0 && !busy ? "var(--x-info)" : undefined,
              color: pages.length > 0 && !busy ? "#fff" : undefined,
            }}
          >
            <SvgIcon path="M14 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8zM14 2v6h6M9 15h6M12 18v-6" />
          </button>
          <span style={{ width: 1, height: 22, background: "var(--x-border)", margin: "0 2px" }} />

          <select
            aria-label="Document filter"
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
            <option value="bw">B&amp;W (Sharp Text)</option>
          </select>
          <select
            aria-label="DPI resolution"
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
            <option value={150}>150 DPI (Light)</option>
            <option value={200}>200 DPI (Standard)</option>
            <option value={300}>300 DPI (High)</option>
          </select>
          <select
            aria-label="Page size"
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
          {currentPage && !cropMode && !cameraOpen && (
            <button
              onClick={() => setShowOriginal((v) => !v)}
              title={showOriginal ? "View Scanned" : "View Raw"}
              aria-label={showOriginal ? "View Scanned" : "View Raw"}
              style={iconBtnStyle}
            >
              <SvgIcon path={showOriginal ? "M17.94 17.94A10.07 10.07 0 0 1 12 20c-7 0-11-8-11-8a18.45 18.45 0 0 1 5.06-5.94M9.9 4.24A9.12 9.12 0 0 1 12 4c7 0 11 8 11 8a18.5 18.5 0 0 1-2.16 3.19M1 1l22 22" : "M1 12s4-8 11-8 11 8 11 8-4 8-11 8-11-8-11-8zM12 15a3 3 0 1 0 0-6 3 3 0 0 0 0 6z"} />
            </button>
          )}
      </div>

      {/* Main split: Preview (left) + Pages sidebar (right) */}
      <div style={{ display: "flex", gap: 14, flex: 1, minHeight: 0 }}>
        <div
          onDragOver={(e) => e.preventDefault()}
          onDrop={handleDrop}
          style={{
            flex: 1.6,
            minHeight: 0,
            minWidth: 0,
            background: "var(--x-l0)",
            borderRadius: 8,
            display: "flex",
            flexDirection: "column",
            alignItems: "center",
            justifyContent: "center",
            overflow: "auto",
            padding: 12,
            position: "relative",
          }}
        >
          {cameraOpen ? (
            <div style={{ display: "flex", flexDirection: "column", alignItems: "center", gap: 10, maxWidth: "100%", maxHeight: "100%" }}>
              <div style={{ position: "relative", display: "inline-block", maxWidth: "100%", maxHeight: "58vh" }}>
                <video
                  ref={videoRef}
                  autoPlay
                  playsInline
                  muted
                  style={{ maxWidth: "100%", maxHeight: "58vh", borderRadius: 8, display: "block" }}
                />
                <svg
                  viewBox="0 0 100 100"
                  preserveAspectRatio="none"
                  style={{ position: "absolute", inset: 0, width: "100%", height: "100%", pointerEvents: "none" }}
                >
                  {liveCorners ? (
                    <polygon
                      points={liveCorners.map(([x, y]) => `${x * 100},${y * 100}`).join(" ")}
                      fill="rgba(46, 204, 113, 0.16)"
                      stroke="#2ecc71"
                      strokeWidth="0.7"
                    />
                  ) : (
                    <rect
                      x="10"
                      y="8"
                      width="80"
                      height="84"
                      fill="none"
                      stroke="rgba(255,255,255,0.45)"
                      strokeWidth="0.5"
                      strokeDasharray="2 2"
                    />
                  )}
                </svg>
              </div>
              <div style={{ display: "flex", gap: 8, alignItems: "center" }}>
                <button
                  onClick={() => void captureFromCamera()}
                  disabled={busy}
                  style={{ fontWeight: 600 }}
                >
                  Capture &amp; Scan
                </button>
                <span style={{ fontSize: 12, color: liveCorners ? "var(--x-success)" : "var(--x-text-2)" }}>
                  {liveCorners ? "Document border detected" : "Align document inside frame"}
                </span>
              </div>
            </div>
          ) : currentPage ? (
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
                src={showOriginal ? currentPage.rawDataUrl : currentPage.processedDataUrl}
                alt={`Page ${selectedIndex + 1}`}
                style={{ maxWidth: "100%", maxHeight: "100%", objectFit: "contain", borderRadius: 4 }}
              />
            )
          ) : (
            <span style={{ fontSize: 13, color: "var(--x-muted)", textAlign: "center", maxWidth: 380, lineHeight: 1.5 }}>
              {hwScanners === null
                ? "Detecting connected WIA scanners…"
                : scanners.length > 0
                  ? `Ready to scan from ${scanners.find((s) => s.device_id === selectedScanner)?.name ?? scanners[0].name}. You can also use Camera Scan, Import Image, or drop files here.`
                  : "Use Camera Scan, Import Image (or drag & drop), Pair HP via QR, or connect a WIA scanner to scan documents into Searchable PDF."}
            </span>
          )}
        </div>

      {(pages.length > 0 || Boolean(ocrText)) && (
      <div style={{ width: 220, flexShrink: 0, display: "flex", flexDirection: "column", gap: 10 }}>
        <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", gap: 8 }}>
          <strong>Pages ({pages.length})</strong>
        </div>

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
                onContextMenu={(e) => {
                  e.preventDefault();
                  setSelectedIndex(i);
                  setPageMenu({ x: e.clientX, y: e.clientY, index: i });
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
                  style={{ width: 48, height: 64, objectFit: "cover", borderRadius: 4, flexShrink: 0 }}
                />
                <div style={{ flex: 1, minWidth: 0, overflow: "hidden" }}>
                  <div style={{ fontSize: 12, fontWeight: 600 }}>Page {i + 1}</div>
                  <div style={{ fontSize: 11, color: "var(--x-text-2)", whiteSpace: "nowrap", overflow: "hidden", textOverflow: "ellipsis" }}>
                    {p.filterMode} · {p.dpi} DPI
                  </div>
                </div>
              </div>
            );
          })}
        </div>
      </div>
      )}
      </div>
      {pageMenu && pages[pageMenu.index] && (
        <div
          onMouseDown={(e) => e.stopPropagation()}
          style={{
            position: "fixed",
            left: Math.min(pageMenu.x, window.innerWidth - 190),
            top: Math.min(pageMenu.y, window.innerHeight - 280),
            zIndex: 1000,
            width: 180,
            background: "var(--x-l1)",
            border: "1px solid var(--x-border-strong)",
            borderRadius: 8,
            boxShadow: "var(--x-shadow-pop)",
            padding: 4,
            display: "flex",
            flexDirection: "column",
            gap: 2,
          }}
        >
          {[
            {
              label: "Move Up",
              disabled: pageMenu.index === 0,
              onClick: () => movePage(pageMenu.index, -1),
            },
            {
              label: "Move Down",
              disabled: pageMenu.index === pages.length - 1,
              onClick: () => movePage(pageMenu.index, 1),
            },
            {
              label: "Rotate Right 90°",
              disabled: busy,
              onClick: () => {
                const target = pages[pageMenu.index];
                if (target) void reprocessPage(pageMenu.index, { rotateDeg: (target.rotateDeg + 90) % 360 });
              },
            },
            {
              label: "Rotate Left 90°",
              disabled: busy,
              onClick: () => {
                const target = pages[pageMenu.index];
                if (target) void reprocessPage(pageMenu.index, { rotateDeg: (target.rotateDeg + 270) % 360 });
              },
            },
            {
              label: "Auto-Crop & Dewarp",
              disabled: busy,
              onClick: () => {
                setSelectedIndex(pageMenu.index);
                void autoCropCurrentPage();
              },
            },
            {
              label: "Save Page as JPG",
              disabled: busy,
              onClick: () => {
                setSelectedIndex(pageMenu.index);
                void saveAsImage();
              },
            },
            {
              label: "Remove Page",
              danger: true,
              onClick: () => removePage(pageMenu.index),
            },
            ...(pages.length > 1
              ? [
                  {
                    label: "Clear All Pages",
                    danger: true,
                    onClick: () => {
                      setPages([]);
                      setSelectedIndex(0);
                      setCropMode(false);
                      setOcrText(null);
                    },
                  },
                ]
              : []),
          ].map((item) => (
            <button
              key={item.label}
              type="button"
              disabled={item.disabled}
              onClick={() => {
                setPageMenu(null);
                item.onClick();
              }}
              style={{
                textAlign: "left",
                padding: "6px 10px",
                fontSize: 12,
                borderRadius: 6,
                border: "none",
                background: "transparent",
                color: item.danger ? "var(--x-danger)" : "var(--x-text)",
                opacity: item.disabled ? 0.4 : 1,
                cursor: item.disabled ? "default" : "pointer",
              }}
            >
              {item.label}
            </button>
          ))}
        </div>
      )}
    </div>
  );
}
