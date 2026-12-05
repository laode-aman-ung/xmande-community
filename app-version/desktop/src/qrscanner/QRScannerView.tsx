import jsQR from "jsqr";
import { useEffect, useRef, useState } from "react";
import { ActuatorBoltIcon, usePhoneCompanionInbox } from "../components/MobilePairingWidget";
import { triggerMobileCapture } from "../lib/api";

interface ScanResult {
  id: string;
  text: string;
  scannedAt: number;
}

function isUrl(text: string): boolean {
  return /^https?:\/\//i.test(text.trim());
}

export default function QRScannerView() {
  const videoRef = useRef<HTMLVideoElement | null>(null);
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const streamRef = useRef<MediaStream | null>(null);
  const rafRef = useRef<number | null>(null);
  const lastTextRef = useRef<string | null>(null);

  const [devices, setDevices] = useState<MediaDeviceInfo[]>([]);
  const [deviceId, setDeviceId] = useState<string>("");
  const [sourceMode, setSourceMode] = useState<"camera" | "phone">("camera");
  const [streaming, setStreaming] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [current, setCurrent] = useState<string | null>(null);
  const [history, setHistory] = useState<ScanResult[]>([]);

  const phone = usePhoneCompanionInbox("qr", (item) => decodeMobileQr(item.data_url));

  function stopCamera() {
    if (rafRef.current) {
      cancelAnimationFrame(rafRef.current);
      rafRef.current = null;
    }
    streamRef.current?.getTracks().forEach((t) => t.stop());
    streamRef.current = null;
    if (videoRef.current) videoRef.current.srcObject = null;
    setStreaming(false);
  }

  async function refreshDevices() {
    if (!navigator.mediaDevices?.enumerateDevices) return;
    try {
      const all = await navigator.mediaDevices.enumerateDevices();
      setDevices(all.filter((d) => d.kind === "videoinput"));
    } catch {
      // ignore enumeration errors before permission
    }
  }

  function tick() {
    const video = videoRef.current;
    const canvas = canvasRef.current;
    if (video && canvas && video.readyState === video.HAVE_ENOUGH_DATA) {
      canvas.width = video.videoWidth;
      canvas.height = video.videoHeight;
      const ctx = canvas.getContext("2d");
      if (ctx) {
        ctx.drawImage(video, 0, 0, canvas.width, canvas.height);
        const imageData = ctx.getImageData(0, 0, canvas.width, canvas.height);
        const code = jsQR(imageData.data, imageData.width, imageData.height);
        if (code && code.data) {
          setCurrent(code.data);
          if (lastTextRef.current !== code.data) {
            lastTextRef.current = code.data;
            setHistory((prev) => [{ id: crypto.randomUUID(), text: code.data, scannedAt: Date.now() }, ...prev]);
          }
        } else {
          lastTextRef.current = null;
          setCurrent(null);
        }
      }
    }
    rafRef.current = requestAnimationFrame(tick);
  }

  async function startCamera(targetDeviceId?: string) {
    setError(null);
    stopCamera();
    try {
      const stream = await navigator.mediaDevices.getUserMedia({
        video: targetDeviceId ? { deviceId: { exact: targetDeviceId } } : true,
        audio: false,
      });
      streamRef.current = stream;
      if (videoRef.current) videoRef.current.srcObject = stream;
      setStreaming(true);
      await refreshDevices();
      tick();
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    }
  }

  useEffect(() => {
    void refreshDevices();
    return () => {
      if (rafRef.current) cancelAnimationFrame(rafRef.current);
      streamRef.current?.getTracks().forEach((t) => t.stop());
    };
  }, []);

  function decodeMobileQr(dataUrl: string) {
    const img = new Image();
    img.onload = () => {
      const canvas = document.createElement("canvas");
      canvas.width = img.width;
      canvas.height = img.height;
      const ctx = canvas.getContext("2d");
      if (!ctx) return;
      ctx.drawImage(img, 0, 0);
      const imageData = ctx.getImageData(0, 0, canvas.width, canvas.height);
      const code = jsQR(imageData.data, imageData.width, imageData.height);
      if (code && code.data) {
        setCurrent(code.data);
        setHistory((prev) => [{ id: crypto.randomUUID(), text: code.data, scannedAt: Date.now() }, ...prev]);
        setError(null);
      } else {
        setError("No QR code detected in the photo from your phone.");
      }
    };
    img.src = dataUrl;
  }

  return (
    <div style={{ display: "flex", flexDirection: "column", gap: 12, height: "100%", maxWidth: 700 }}>
      <div style={{ display: "flex", gap: 8, alignItems: "center", flexWrap: "wrap", flexShrink: 0 }}>
        {(() => {
          const phoneLabel = phone.deviceName || "Phone";
          const camOptions = devices.map((d, i) => ({
            value: `cam:${d.deviceId}`,
            label: d.label || `Camera ${i + 1}`,
          }));
          const allOptions = [
            ...camOptions,
            ...(phone.connected ? [{ value: "phone", label: phoneLabel }] : []),
          ];
          const currentVal =
            sourceMode === "phone" && phone.connected
              ? "phone"
              : camOptions.some((o) => o.value === `cam:${deviceId}`)
                ? `cam:${deviceId}`
                : (allOptions[0]?.value ?? "");
          return (
            <>
              <span style={{ display: "inline-flex", alignItems: "center", gap: 5 }}>
                <ActuatorBoltIcon size={14} />
                <select
                  value={currentVal}
                  disabled={allOptions.length === 0}
                  onChange={(e) => {
                    const val = e.target.value;
                    if (val === "phone") {
                      stopCamera();
                      setSourceMode("phone");
                    } else if (val.startsWith("cam:")) {
                      const id = val.slice(4);
                      setSourceMode("camera");
                      setDeviceId(id);
                      if (streaming) {
                        void startCamera(id || undefined);
                      }
                    }
                  }}
                  aria-label="Select camera or phone actuator"
                >
                  {allOptions.length === 0 ? (
                    <option value="">No device connected</option>
                  ) : (
                    allOptions.map((o) => (
                      <option key={o.value} value={o.value}>
                        {o.label}
                      </option>
                    ))
                  )}
                </select>
              </span>
              {currentVal === "phone" ? (
                <button
                  onClick={() => {
                    setError(null);
                    void triggerMobileCapture("qr").catch((err) =>
                      setError(err instanceof Error ? err.message : String(err)),
                    );
                  }}
                >
                  Start QR Scan
                </button>
              ) : streaming ? (
                <button onClick={stopCamera}>Stop Camera</button>
              ) : (
                <button
                  disabled={devices.length === 0}
                  onClick={() => void startCamera((currentVal.startsWith("cam:") ? currentVal.slice(4) : deviceId) || undefined)}
                >
                  Start Camera
                </button>
              )}
            </>
          );
        })()}
      </div>
      {error && <p style={{ color: "var(--x-danger)", flexShrink: 0 }}>{error}</p>}

      <div
        style={{
          position: "relative",
          flexShrink: 0,
          minHeight: 220,
          background: "var(--x-l0)",
          borderRadius: 8,
          display: "flex",
          alignItems: "center",
          justifyContent: "center",
          overflow: "hidden",
        }}
      >
        <video
          ref={videoRef}
          autoPlay
          muted
          playsInline
          style={{ width: "100%", display: streaming ? "block" : "none" }}
        />
        {!streaming && (
          <span style={{ fontSize: 13, color: "var(--x-muted)", textAlign: "center", padding: 16 }}>
            Camera is off. Select a device and click "Start Camera", or use "Pair Phone via QR".
          </span>
        )}
      </div>
      <canvas ref={canvasRef} style={{ display: "none" }} />

      {current && (
        <div style={{ display: "flex", alignItems: "center", gap: 8, flexShrink: 0 }}>
          <span
            style={{
              flex: 1,
              overflow: "hidden",
              textOverflow: "ellipsis",
              whiteSpace: "nowrap",
              fontFamily: "monospace",
              fontSize: 13,
            }}
          >
            {current}
          </span>
          <button onClick={() => navigator.clipboard.writeText(current)}>Copy</button>
          {isUrl(current) && <button onClick={() => void window.xone.openExternal(current)}>Open</button>}
        </div>
      )}

      <div style={{ flex: 1, minHeight: 0, overflow: "auto" }}>
        <div style={{ fontSize: 11, color: "var(--x-text-2)", textTransform: "uppercase", letterSpacing: 0.5, marginBottom: 6 }}>
          History
        </div>
        {history.length === 0 && <p style={{ fontSize: 12, color: "var(--x-muted)" }}>No codes scanned yet.</p>}
        {history.map((h) => (
          <div
            key={h.id}
            style={{ display: "flex", alignItems: "center", gap: 8, padding: "4px 0", borderBottom: "1px solid var(--x-border)" }}
          >
            <span
              style={{
                flex: 1,
                overflow: "hidden",
                textOverflow: "ellipsis",
                whiteSpace: "nowrap",
                fontFamily: "monospace",
                fontSize: 12,
              }}
            >
              {h.text}
            </span>
            <span style={{ fontSize: 10, color: "var(--x-muted)", flexShrink: 0 }}>
              {new Date(h.scannedAt).toLocaleTimeString()}
            </span>
            <button onClick={() => navigator.clipboard.writeText(h.text)} style={{ fontSize: 11 }}>
              Copy
            </button>
          </div>
        ))}
      </div>
    </div>
  );
}
