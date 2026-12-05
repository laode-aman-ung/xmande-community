import { useEffect, useRef, useState } from "react";
import { ActuatorBoltIcon, usePhoneCompanionInbox } from "../components/MobilePairingWidget";
import { type MobileInboxItem, transcribeAudio, triggerMobileCapture } from "../lib/api";

type Status = "idle" | "recording" | "paused" | "stopped";
const PLAYBACK_SPEEDS = [1, 1.25, 1.5, 2] as const;

function formatElapsed(ms: number): string {
  const totalSeconds = Math.max(0, Math.floor(ms / 1000));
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

  const audioCtxRef = useRef<AudioContext | null>(null);
  const meterRafRef = useRef<number | null>(null);
  const audioRef = useRef<HTMLAudioElement | null>(null);

  const [devices, setDevices] = useState<MediaDeviceInfo[]>([]);
  const [deviceId, setDeviceId] = useState<string>("");
  const [sourceMode, setSourceMode] = useState<"mic" | "phone">("mic");
  const [status, setStatus] = useState<Status>("idle");
  const [elapsed, setElapsed] = useState(0);
  const [micLevel, setMicLevel] = useState(0);

  const [audioUrl, setAudioUrl] = useState<string | null>(null);
  const [blob, setBlob] = useState<Blob | null>(null);
  const [playing, setPlaying] = useState(false);
  const [playTime, setPlayTime] = useState(0);
  const [duration, setDuration] = useState(0);
  const [speedIdx, setSpeedIdx] = useState(0);

  const [error, setError] = useState<string | null>(null);
  const [savedPath, setSavedPath] = useState<string | null>(null);
  const [phoneNotice, setPhoneNotice] = useState<string | null>(null);
  const [transcript, setTranscript] = useState<string | null>(null);
  const [transcribing, setTranscribing] = useState(false);

  const playbackSpeed = PLAYBACK_SPEEDS[speedIdx];

  const phone = usePhoneCompanionInbox("voice", (item) => {
    void receiveFromPhone(item);
  });

  function stopMeter() {
    if (meterRafRef.current !== null) {
      cancelAnimationFrame(meterRafRef.current);
      meterRafRef.current = null;
    }
    if (audioCtxRef.current) {
      void audioCtxRef.current.close().catch(() => {});
      audioCtxRef.current = null;
    }
    setMicLevel(0);
  }

  function startMeter(stream: MediaStream) {
    stopMeter();
    try {
      const ctx = new AudioContext();
      const source = ctx.createMediaStreamSource(stream);
      const analyser = ctx.createAnalyser();
      analyser.fftSize = 256;
      source.connect(analyser);
      audioCtxRef.current = ctx;
      const data = new Uint8Array(analyser.frequencyBinCount);
      const tick = () => {
        analyser.getByteTimeDomainData(data);
        let peak = 0;
        for (let i = 0; i < data.length; i++) {
          const v = Math.abs(data[i] - 128) / 128;
          if (v > peak) peak = v;
        }
        setMicLevel(Math.min(1, peak * 1.8));
        meterRafRef.current = requestAnimationFrame(tick);
      };
      meterRafRef.current = requestAnimationFrame(tick);
    } catch {
      // ignore AudioContext failures
    }
  }

  async function refreshDevices() {
    if (!navigator.mediaDevices?.enumerateDevices) return;
    try {
      const all = await navigator.mediaDevices.enumerateDevices();
      setDevices(all.filter((d) => d.kind === "audioinput"));
    } catch {
      // ignore enumeration errors before permission
    }
  }

  async function receiveFromPhone(item: MobileInboxItem) {
    setError(null);
    setSavedPath(null);
    setTranscript(null);
    setPlaying(false);
    setPlayTime(0);
    setDuration(0);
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
    if (audioRef.current) {
      audioRef.current.playbackRate = playbackSpeed;
    }
  }, [playbackSpeed, audioUrl]);

  useEffect(() => {
    void refreshDevices();
    navigator.mediaDevices?.addEventListener?.("devicechange", refreshDevices);
    return () => {
      navigator.mediaDevices?.removeEventListener?.("devicechange", refreshDevices);
      stopMeter();
      streamRef.current?.getTracks().forEach((t) => t.stop());
      if (audioUrl) URL.revokeObjectURL(audioUrl);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  async function start(targetDeviceId?: string) {
    setError(null);
    setSavedPath(null);
    setPhoneNotice(null);
    setTranscript(null);
    setPlaying(false);
    setPlayTime(0);
    setDuration(0);
    if (audioUrl) URL.revokeObjectURL(audioUrl);
    setAudioUrl(null);
    setBlob(null);
    try {
      const stream = await navigator.mediaDevices.getUserMedia({
        audio: targetDeviceId ? { deviceId: { exact: targetDeviceId } } : true,
      });
      await refreshDevices();
      streamRef.current = stream;
      startMeter(stream);
      chunksRef.current = [];
      const recorder = new MediaRecorder(stream);
      recorder.ondataavailable = (e) => {
        if (e.data.size > 0) chunksRef.current.push(e.data);
      };
      recorder.onstop = () => {
        stopMeter();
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
      stopMeter();
      setError(err instanceof Error ? err.message : String(err));
    }
  }

  function pause() {
    recorderRef.current?.pause();
    pausedMsRef.current = elapsed;
    setMicLevel(0);
    setStatus("paused");
  }

  function resume() {
    recorderRef.current?.resume();
    startedAtRef.current = Date.now();
    setStatus("recording");
  }

  function stop() {
    recorderRef.current?.stop();
    stopMeter();
    setStatus("stopped");
  }

  function togglePlay() {
    const el = audioRef.current;
    if (!el) return;
    if (el.paused) {
      void el.play().catch((err) => setError(err instanceof Error ? err.message : String(err)));
    } else {
      el.pause();
    }
  }

  function stopPlayback() {
    const el = audioRef.current;
    if (!el) return;
    el.pause();
    el.currentTime = 0;
    setPlayTime(0);
    setPlaying(false);
  }

  function discard() {
    stopPlayback();
    setTranscript(null);
    if (audioUrl) URL.revokeObjectURL(audioUrl);
    setAudioUrl(null);
    setBlob(null);
    setElapsed(0);
    setPlayTime(0);
    setDuration(0);
    setSavedPath(null);
    setPhoneNotice(null);
    setError(null);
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

  const effectiveDuration = duration > 0 && Number.isFinite(duration) ? duration : elapsed / 1000;

  return (
    <div style={{ display: "flex", flexDirection: "column", gap: 14, maxWidth: 520 }}>
      <div style={{ display: "flex", alignItems: "center", gap: 14 }}>
        <div style={{ fontSize: 36, fontVariantNumeric: "tabular-nums" }}>{formatElapsed(elapsed)}</div>
        {status === "recording" && (
          <div style={{ flex: 1, maxWidth: 180, display: "flex", alignItems: "center", gap: 8 }}>
            <span style={{ fontSize: 11, color: "var(--x-danger)", fontWeight: 600 }}>REC</span>
            <div style={{ flex: 1, height: 6, borderRadius: 999, background: "var(--x-l2)", overflow: "hidden" }}>
              <div
                style={{
                  width: `${Math.round(micLevel * 100)}%`,
                  height: "100%",
                  background: "var(--x-danger)",
                  transition: "width 80ms linear",
                }}
              />
            </div>
          </div>
        )}
      </div>

      <div style={{ display: "flex", gap: 8, flexWrap: "wrap", alignItems: "center" }}>
        {(() => {
          const phoneLabel = phone.deviceName || "Phone";
          const micOptions = devices.map((d, i) => ({
            value: `mic:${d.deviceId}`,
            label: d.label || `Microphone ${i + 1}`,
          }));
          const allOptions = [
            ...micOptions,
            ...(phone.connected ? [{ value: "phone", label: phoneLabel }] : []),
          ];
          const currentVal =
            sourceMode === "phone" && phone.connected
              ? "phone"
              : micOptions.some((o) => o.value === `mic:${deviceId}`)
                ? `mic:${deviceId}`
                : (allOptions[0]?.value ?? "");
          const isBusy = status === "recording" || status === "paused";
          return (
            <>
              <span style={{ display: "inline-flex", alignItems: "center", gap: 5 }}>
                <ActuatorBoltIcon size={14} />
                <select
                  value={currentVal}
                  disabled={allOptions.length === 0 || isBusy}
                  onChange={(e) => {
                    const val = e.target.value;
                    if (val === "phone") {
                      setSourceMode("phone");
                      setPhoneNotice(`${phoneLabel} selected — click "Record" to record on your phone.`);
                    } else if (val.startsWith("mic:")) {
                      setSourceMode("mic");
                      setDeviceId(val.slice(4));
                      setPhoneNotice(null);
                    }
                  }}
                  aria-label="Select microphone or phone actuator"
                  style={{ maxWidth: 220 }}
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
              {(status === "idle" || status === "stopped") && (
                <button
                  disabled={allOptions.length === 0}
                  onClick={() => {
                    if (currentVal === "phone") {
                      setError(null);
                      setSavedPath(null);
                      setTranscript(null);
                      setPhoneNotice("Recording requested on phone…");
                      void triggerMobileCapture("voice").catch((err) =>
                        setError(err instanceof Error ? err.message : String(err)),
                      );
                    } else {
                      void start((currentVal.startsWith("mic:") ? currentVal.slice(4) : deviceId) || undefined);
                    }
                  }}
                >
                  {status === "stopped" ? "Record new" : "● Record"}
                </button>
              )}
              {status === "recording" && <button onClick={pause}>⏸ Pause</button>}
              {status === "paused" && <button onClick={resume}>▶ Resume</button>}
              {(status === "recording" || status === "paused") && <button onClick={stop}>⏹ Stop</button>}
              {status === "stopped" && blob && (
                <>
                  <button onClick={save}>Save</button>
                  <button onClick={transcribe} disabled={transcribing}>
                    {transcribing ? "Transcribing…" : "Transcribe"}
                  </button>
                  <button onClick={discard}>Clear</button>
                </>
              )}
            </>
          );
        })()}
      </div>

      {error && <p style={{ color: "var(--x-danger)" }}>{error}</p>}
      {phoneNotice && <p style={{ color: "var(--x-success)" }}>{phoneNotice}</p>}
      {savedPath && <p style={{ color: "var(--x-success)" }}>Saved to {savedPath}</p>}

      {audioUrl && (
        <div
          style={{
            display: "flex",
            alignItems: "center",
            gap: 8,
            padding: "8px 10px",
            borderRadius: 8,
            background: "var(--x-l1)",
            border: "1px solid var(--x-border)",
          }}
        >
          <audio
            ref={audioRef}
            src={audioUrl}
            onPlay={() => setPlaying(true)}
            onPause={() => setPlaying(false)}
            onEnded={() => {
              setPlaying(false);
              setPlayTime(0);
            }}
            onLoadedMetadata={(e) => {
              const d = e.currentTarget.duration;
              if (Number.isFinite(d) && d > 0) setDuration(d);
            }}
            onTimeUpdate={(e) => setPlayTime(e.currentTarget.currentTime)}
            style={{ display: "none" }}
          />
          <button type="button" onClick={togglePlay} title={playing ? "Pause" : "Play"}>
            {playing ? "⏸ Pause" : "▶ Play"}
          </button>
          <button type="button" onClick={stopPlayback} title="Stop playback">
            ⏹ Stop
          </button>
          <input
            type="range"
            min={0}
            max={Math.max(effectiveDuration, 0.1)}
            step={0.1}
            value={Math.min(playTime, Math.max(effectiveDuration, 0.1))}
            onChange={(e) => {
              const next = Number(e.target.value);
              setPlayTime(next);
              if (audioRef.current) audioRef.current.currentTime = next;
            }}
            aria-label="Seek audio position"
            style={{ flex: 1, minWidth: 80 }}
          />
          <span style={{ fontSize: 12, color: "var(--x-text-2)", fontVariantNumeric: "tabular-nums", whiteSpace: "nowrap" }}>
            {formatElapsed(playTime * 1000)} / {formatElapsed(effectiveDuration * 1000)}
          </span>
          <button
            type="button"
            onClick={() => setSpeedIdx((i) => (i + 1) % PLAYBACK_SPEEDS.length)}
            title="Playback speed"
          >
            {playbackSpeed}x
          </button>
        </div>
      )}

      {transcript !== null && (
        <div style={{ display: "flex", flexDirection: "column", gap: 6 }}>
          <textarea readOnly rows={6} value={transcript} style={{ resize: "vertical" }} />
          <button onClick={() => void navigator.clipboard.writeText(transcript)} style={{ alignSelf: "flex-start" }}>
            Copy transcript
          </button>
        </div>
      )}
    </div>
  );
}
