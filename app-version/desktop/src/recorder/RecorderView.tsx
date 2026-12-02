import { useEffect, useRef, useState } from "react";
import MobilePairingWidget from "../components/MobilePairingWidget";
import { type MobileInboxItem, transcribeAudio } from "../lib/api";

type Status = "idle" | "recording" | "paused" | "stopped";

function formatElapsed(ms: number): string {
  const totalSeconds = Math.floor(ms / 1000);
  const mm = String(Math.floor(totalSeconds / 60)).padStart(2, "0");
  const ss = String(totalSeconds % 60).padStart(2, "0");
  return `${mm}:${ss}`;
}

export default function RecorderView() {
  const streamRef = useRef<MediaStream | null>(null);
  const recorderRef = useRef<MediaRecorder | null>(null);
  const chunksRef = useRef<Blob[]>([]);
  const startedAtRef = useRef(0);
  const pausedMsRef = useRef(0);

  const [status, setStatus] = useState<Status>("idle");
  const [elapsed, setElapsed] = useState(0);
  const [audioUrl, setAudioUrl] = useState<string | null>(null);
  const [blob, setBlob] = useState<Blob | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [savedPath, setSavedPath] = useState<string | null>(null);
  const [phoneNotice, setPhoneNotice] = useState<string | null>(null);
  const [transcript, setTranscript] = useState<string | null>(null);
  const [transcribing, setTranscribing] = useState(false);

  async function receiveFromPhone(item: MobileInboxItem) {
    setError(null);
    setSavedPath(null);
    setTranscript(null);
    if (audioUrl) URL.revokeObjectURL(audioUrl);
    try {
      const res = await fetch(item.data_url);
      const audioBlob = await res.blob();
      setBlob(audioBlob);
      setAudioUrl(URL.createObjectURL(audioBlob));
      setStatus("stopped");
      setPhoneNotice(`Received from phone: ${item.filename}`);
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    }
  }

  async function transcribe() {
    if (!blob) return;
    setTranscribing(true);
    setError(null);
    try {
      setTranscript((await transcribeAudio(blob)).text || "(No speech detected.)");
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setTranscribing(false);
    }
  }

  useEffect(() => {
    if (status !== "recording") return;
    const id = setInterval(() => setElapsed(pausedMsRef.current + (Date.now() - startedAtRef.current)), 200);
    return () => clearInterval(id);
  }, [status]);

  useEffect(() => {
    return () => {
      streamRef.current?.getTracks().forEach((t) => t.stop());
      if (audioUrl) URL.revokeObjectURL(audioUrl);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  async function start() {
    setError(null);
    setSavedPath(null);
    setTranscript(null);
    if (audioUrl) URL.revokeObjectURL(audioUrl);
    setAudioUrl(null);
    setBlob(null);
    try {
      const stream = await navigator.mediaDevices.getUserMedia({ audio: true });
      streamRef.current = stream;
      chunksRef.current = [];
      const recorder = new MediaRecorder(stream);
      recorder.ondataavailable = (e) => {
        if (e.data.size > 0) chunksRef.current.push(e.data);
      };
      recorder.onstop = () => {
        const recorded = new Blob(chunksRef.current, { type: "audio/webm" });
        setBlob(recorded);
        setAudioUrl(URL.createObjectURL(recorded));
        stream.getTracks().forEach((t) => t.stop());
      };
      recorder.start();
      recorderRef.current = recorder;
      pausedMsRef.current = 0;
      startedAtRef.current = Date.now();
      setElapsed(0);
      setStatus("recording");
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    }
  }

  function pause() {
    recorderRef.current?.pause();
    pausedMsRef.current = elapsed;
    setStatus("paused");
  }

  function resume() {
    recorderRef.current?.resume();
    startedAtRef.current = Date.now();
    setStatus("recording");
  }

  function stop() {
    recorderRef.current?.stop();
    setStatus("stopped");
  }

  function discard() {
    setTranscript(null);
    if (audioUrl) URL.revokeObjectURL(audioUrl);
    setAudioUrl(null);
    setBlob(null);
    setElapsed(0);
    setSavedPath(null);
    setStatus("idle");
  }

  async function save() {
    if (!blob) return;
    const reader = new FileReader();
    const dataUrl = await new Promise<string>((resolve, reject) => {
      reader.onload = () => resolve(reader.result as string);
      reader.onerror = () => reject(reader.error);
      reader.readAsDataURL(blob);
    });
    const saved = await window.xone.saveFile(`voice-memo-${Date.now()}.webm`, dataUrl);
    if (saved) setSavedPath(saved);
  }

  return (
    <div style={{ display: "flex", flexDirection: "column", gap: 14, maxWidth: 480 }}>

      <div style={{ fontSize: 36, fontVariantNumeric: "tabular-nums" }}>{formatElapsed(elapsed)}</div>

      <div style={{ display: "flex", gap: 8, flexWrap: "wrap", alignItems: "center" }}>
        {status === "idle" && <button onClick={start}>● Record</button>}
        {status === "recording" && <button onClick={pause}>Pause</button>}
        {status === "paused" && <button onClick={resume}>Resume</button>}
        {(status === "recording" || status === "paused") && <button onClick={stop}>Stop</button>}
        {status === "stopped" && (
          <>
            <button onClick={save}>Save…</button>
            <button onClick={transcribe} disabled={transcribing}>
              {transcribing ? "Transcribing…" : "Transcribe"}
            </button>
            <button onClick={discard}>Discard</button>
            <button onClick={start}>Record new</button>
          </>
        )}
        {(status === "idle" || status === "stopped") && (
          <MobilePairingWidget mode="voice" onReceive={(item) => void receiveFromPhone(item)} />
        )}
      </div>

      {error && <p style={{ color: "var(--x-danger)" }}>{error}</p>}
      {phoneNotice && <p style={{ color: "var(--x-success)" }}>{phoneNotice}</p>}
      {savedPath && <p style={{ color: "var(--x-success)" }}>Saved to {savedPath}</p>}

      {audioUrl && <audio src={audioUrl} controls style={{ width: "100%" }} />}

      {transcript !== null && (
        <div style={{ display: "flex", flexDirection: "column", gap: 6 }}>
          <textarea readOnly rows={6} value={transcript} style={{ resize: "vertical" }} />
          <button onClick={() => void navigator.clipboard.writeText(transcript)} style={{ alignSelf: "flex-start" }}>
            Copy text
          </button>
        </div>
      )}

      <p style={{ fontSize: 12, color: "var(--x-muted)" }}>
        Recordings are saved as .webm audio files via the Save dialog. Transcribe turns speech into text on this
        computer (the first time downloads a ~460 MB speech model).
      </p>
    </div>
  );
}
