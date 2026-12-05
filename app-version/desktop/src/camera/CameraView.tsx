import { useEffect, useRef, useState } from "react";
import { ActuatorBoltIcon, usePhoneCompanionInbox } from "../components/MobilePairingWidget";
import { triggerMobileCapture } from "../lib/api";

interface CapturedPhoto {
  url: string;
  name: string;
}

export default function CameraView() {
  const videoRef = useRef<HTMLVideoElement | null>(null);
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const streamRef = useRef<MediaStream | null>(null);
  const [devices, setDevices] = useState<MediaDeviceInfo[]>([]);
  const [deviceId, setDeviceId] = useState<string>("");
  const [sourceMode, setSourceMode] = useState<"camera" | "phone">("camera");
  const [streaming, setStreaming] = useState(false);
  const [phoneActive, setPhoneActive] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [captured, setCaptured] = useState<CapturedPhoto | null>(null);
  const [status, setStatus] = useState<string | null>(null);

  const capturedUrl = captured?.url ?? null;

  const phone = usePhoneCompanionInbox("camera", (item) => {
    addCapture(item.data_url, item.filename || `xone-phone-${Date.now()}.jpg`);
    setStatus(`Received from phone: ${item.filename}`);
  });

  function startPhoneCapture() {
    setError(null);
    setStatus("Opening camera on phone…");
    void triggerMobileCapture("camera").catch((err) =>
      setError(err instanceof Error ? err.message : String(err)),
    );
  }

  function stopStream() {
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

  async function startStream(targetDeviceId?: string) {
    setError(null);
    stopStream();
    try {
      const stream = await navigator.mediaDevices.getUserMedia({
        video: targetDeviceId ? { deviceId: { exact: targetDeviceId } } : true,
        audio: false,
      });
      streamRef.current = stream;
      if (videoRef.current) {
        videoRef.current.srcObject = stream;
        void videoRef.current.play().catch(() => {});
      }
      setStreaming(true);
      await refreshDevices();
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    }
  }

  useEffect(() => {
    if (streaming && videoRef.current && streamRef.current) {
      if (videoRef.current.srcObject !== streamRef.current) {
        videoRef.current.srcObject = streamRef.current;
      }
      void videoRef.current.play().catch(() => {});
    }
  }, [streaming]);

  useEffect(() => {
    void refreshDevices();
    navigator.mediaDevices?.addEventListener?.("devicechange", refreshDevices);
    return () => {
      navigator.mediaDevices?.removeEventListener?.("devicechange", refreshDevices);
      streamRef.current?.getTracks().forEach((t) => t.stop());
    };
  }, []);

  function addCapture(url: string, name: string) {
    setCaptured({ url, name });
  }

  function capture() {
    const video = videoRef.current;
    const canvas = canvasRef.current;
    if (!video || !canvas) return;
    canvas.width = video.videoWidth;
    canvas.height = video.videoHeight;
    const ctx = canvas.getContext("2d");
    if (!ctx) return;
    ctx.drawImage(video, 0, 0, canvas.width, canvas.height);
    addCapture(canvas.toDataURL("image/png"), `xone-photo-${Date.now()}.png`);
    setStatus(null);
  }

  async function saveCapture() {
    if (!captured) return;
    const savedPath = await window.xone.saveFile(captured.name, captured.url);
    setStatus(savedPath ? `Saved to ${savedPath}` : null);
  }

  async function printCapture() {
    if (!capturedUrl) return;
    const html = `<!doctype html><html><body style="margin:0;text-align:center"><img src="${capturedUrl}" style="max-width:100%;max-height:98vh"/></body></html>`;
    const res = await window.xone.printers.printHtml(html);
    setStatus(res.success ? "Sent to printer." : res.error || "Print failed");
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
                      stopStream();
                      setPhoneActive(false);
                      setSourceMode("phone");
                      setStatus(`${phoneLabel} selected — click "Start Camera" to begin.`);
                    } else if (val.startsWith("cam:")) {
                      const id = val.slice(4);
                      setPhoneActive(false);
                      setSourceMode("camera");
                      setDeviceId(id);
                      if (streaming) {
                        void startStream(id || undefined);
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
              {(currentVal === "phone" ? phoneActive : streaming) ? (
                <>
                  <button
                    onClick={() => {
                      if (currentVal === "phone") {
                        setPhoneActive(false);
                        setStatus(null);
                      } else {
                        stopStream();
                      }
                    }}
                  >
                    Stop Camera
                  </button>
                  <button
                    onClick={() => {
                      if (currentVal === "phone") {
                        startPhoneCapture();
                      } else {
                        capture();
                      }
                    }}
                  >
                    Capture
                  </button>
                </>
              ) : (
                <button
                  disabled={allOptions.length === 0}
                  onClick={() => {
                    if (currentVal === "phone") {
                      setPhoneActive(true);
                      startPhoneCapture();
                    } else {
                      void startStream((currentVal.startsWith("cam:") ? currentVal.slice(4) : deviceId) || undefined);
                    }
                  }}
                >
                  Start Camera
                </button>
              )}
            </>
          );
        })()}
        {capturedUrl && <button onClick={saveCapture}>Save photo</button>}
        {capturedUrl && <button onClick={() => void printCapture()}>Print</button>}
        {capturedUrl && (
          <button
            onClick={() => {
              setCaptured(null);
              setStatus(null);
            }}
          >
            Clear
          </button>
        )}
      </div>

      {error && <p style={{ color: "var(--x-danger)" }}>{error}</p>}
      {status && <p style={{ color: "var(--x-success)" }}>{status}</p>}

      <div style={{ display: "flex", gap: 16, flex: 1, minHeight: 0 }}>
        {(streaming || !capturedUrl) && (
          <div
            style={{
              flex: 1,
              minWidth: 0,
              background: "var(--x-l0)",
              borderRadius: 8,
              position: "relative",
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
              style={{ width: "100%", height: "100%", objectFit: "contain", display: streaming ? "block" : "none" }}
            />
            {!streaming && (
              <span style={{ fontSize: 13, color: "var(--x-muted)", textAlign: "center", padding: 16 }}>
                {sourceMode === "phone" && phone.connected
                  ? phoneActive
                    ? "Phone camera active — capture on your phone or click \"Capture\"."
                    : "Phone selected. Click \"Start Camera\" to open the camera on your phone."
                  : "Camera is off. Select a device and click \"Start Camera\"."}
              </span>
            )}
          </div>
        )}
        {capturedUrl && (
          <div
            style={{
              flex: 1,
              minWidth: 0,
              minHeight: 0,
              background: "var(--x-l0)",
              borderRadius: 8,
              display: "flex",
              alignItems: "center",
              justifyContent: "center",
              overflow: "hidden",
            }}
          >
            <img
              src={capturedUrl}
              alt="Captured"
              style={{ width: "100%", height: "100%", objectFit: "contain" }}
            />
          </div>
        )}
      </div>
      <canvas ref={canvasRef} style={{ display: "none" }} />
    </div>
  );
}
