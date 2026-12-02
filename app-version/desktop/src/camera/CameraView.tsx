import { useEffect, useRef, useState } from "react";
import MobilePairingWidget from "../components/MobilePairingWidget";

export default function CameraView() {
  const videoRef = useRef<HTMLVideoElement | null>(null);
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const streamRef = useRef<MediaStream | null>(null);
  const [devices, setDevices] = useState<MediaDeviceInfo[]>([]);
  const [deviceId, setDeviceId] = useState<string>("");
  const [streaming, setStreaming] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [capturedUrl, setCapturedUrl] = useState<string | null>(null);
  const [status, setStatus] = useState<string | null>(null);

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
      if (videoRef.current) videoRef.current.srcObject = stream;
      setStreaming(true);
      await refreshDevices();
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    }
  }

  useEffect(() => {
    void refreshDevices();
    return () => {
      streamRef.current?.getTracks().forEach((t) => t.stop());
    };
  }, []);

  function capture() {
    const video = videoRef.current;
    const canvas = canvasRef.current;
    if (!video || !canvas) return;
    canvas.width = video.videoWidth;
    canvas.height = video.videoHeight;
    const ctx = canvas.getContext("2d");
    if (!ctx) return;
    ctx.drawImage(video, 0, 0, canvas.width, canvas.height);
    setCapturedUrl(canvas.toDataURL("image/png"));
    setStatus(null);
  }

  async function saveCapture() {
    if (!capturedUrl) return;
    const savedPath = await window.xone.saveFile(`xone-photo-${Date.now()}.png`, capturedUrl);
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
        <select
          value={deviceId}
          onChange={(e) => {
            const id = e.target.value;
            setDeviceId(id);
            if (streaming) {
              void startStream(id || undefined);
            }
          }}
          aria-label="Select camera device"
        >
          <option value="">Device Camera (Default)</option>
          {devices.map((d, i) => (
            <option key={d.deviceId || i} value={d.deviceId}>
              {d.label || `Camera ${i + 1}`}
            </option>
          ))}
        </select>
        {streaming ? (
          <>
            <button onClick={stopStream}>Stop Camera</button>
            <button onClick={capture}>Capture</button>
          </>
        ) : (
          <button onClick={() => void startStream(deviceId || undefined)}>Start Camera</button>
        )}
        <MobilePairingWidget
          mode="camera"
          onReceive={(item) => {
            setCapturedUrl(item.data_url);
            setStatus(`Received from phone: ${item.filename}`);
          }}
        />
        {capturedUrl && <button onClick={saveCapture}>Save photo</button>}
        {capturedUrl && <button onClick={() => void printCapture()}>Print</button>}
      </div>

      {error && <p style={{ color: "var(--x-danger)" }}>{error}</p>}
      {status && <p style={{ color: "var(--x-success)" }}>{status}</p>}

      <div style={{ display: "flex", gap: 16, flex: 1, minHeight: 0 }}>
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
              Camera is off. Select a device and click "Start Camera", or use "Pair Phone via QR".
            </span>
          )}
        </div>
        {capturedUrl && (
          <img
            src={capturedUrl}
            alt="Captured"
            style={{ flex: 1, minWidth: 0, objectFit: "contain", background: "var(--x-l0)", borderRadius: 8 }}
          />
        )}
      </div>
      <canvas ref={canvasRef} style={{ display: "none" }} />
    </div>
  );
}
