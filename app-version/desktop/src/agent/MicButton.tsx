import { useEffect, useRef, useState } from "react";
import { transcribeAudio, transcribeStatus } from "../lib/api";
import { MicStream } from "../lib/voiceRecorder";

type State = "idle" | "recording" | "working";

const SILENCE_STOP_MS = 1500;
const MAX_RECORDING_MS = 2 * 60 * 1000;
const WAVE_BARS = 16;

function MicIcon() {
  return (
    <svg
      width="14"
      height="14"
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="2"
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
    >
      <rect x="9" y="2" width="6" height="12" rx="3" />
      <path d="M5 10a7 7 0 0 0 14 0" />
      <line x1="12" y1="17" x2="12" y2="21" />
      <line x1="8" y1="21" x2="16" y2="21" />
    </svg>
  );
}

function StopIcon() {
  return (
    <svg width="10" height="10" viewBox="0 0 10 10" fill="currentColor" aria-hidden="true">
      <rect x="1" y="1" width="8" height="8" rx="1.5" />
    </svg>
  );
}

/** Live loudness bars, newest on the right, like ChatGPT's dictation waveform. */
export function Waveform({ levels, color = "#e74c3c", height = 18 }: { levels: number[]; color?: string; height?: number }) {
  return (
    <span style={{ display: "flex", alignItems: "center", gap: 2, height }} aria-hidden="true">
      {levels.map((level, i) => (
        <span
          key={i}
          style={{
            width: 3,
            height: Math.max(3, Math.round(level * height)),
            borderRadius: 2,
            background: color,
            transition: "height 60ms linear",
          }}
        />
      ))}
    </span>
  );
}

function formatClock(ms: number): string {
  const s = Math.floor(ms / 1000);
  return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, "0")}`;
}

/** Dictation, ChatGPT/Gemini style: click to talk; it stops by itself when you pause (or
 * click again). The recording is transcribed locally (agent-core's Whisper) and handed to
 * `onText` — put into the prompt box for the user to check, never sent on its own. */
export default function MicButton({ onText, disabled }: { onText: (text: string) => void; disabled?: boolean }) {
  const [state, setState] = useState<State>("idle");
  const [hint, setHint] = useState<string | null>(null);
  const [levels, setLevels] = useState<number[]>(() => Array(WAVE_BARS).fill(0));
  const [elapsed, setElapsed] = useState(0);
  const micRef = useRef<MicStream | null>(null);
  const stopRef = useRef<(() => void) | null>(null);

  useEffect(
    () => () => {
      stopRef.current?.();
      micRef.current?.close();
    },
    [],
  );

  async function start() {
    setHint(null);
    let mic: MicStream;
    try {
      mic = await MicStream.open();
    } catch (err) {
      setHint(err instanceof Error ? `Microphone unavailable: ${err.message}` : "Microphone unavailable.");
      return;
    }
    micRef.current = mic;
    setLevels(Array(WAVE_BARS).fill(0));
    setElapsed(0);
    setState("recording");
    const startedAt = performance.now();
    const recording = mic.record({
      silenceMs: SILENCE_STOP_MS,
      maxMs: MAX_RECORDING_MS,
      onLevel: (level) => {
        setLevels((prev) => [...prev.slice(1), level]);
        setElapsed(performance.now() - startedAt);
      },
    });
    stopRef.current = recording.stop;
    try {
      const { blob, hadSpeech } = await recording.done;
      if (!hadSpeech) {
        setHint("Didn't hear anything — try again.");
        return;
      }
      setState("working");
      const status = await transcribeStatus().catch(() => null);
      if (status && !status.downloaded) setHint("First use: downloading the speech model (~460 MB)…");
      const { text } = await transcribeAudio(blob);
      if (text) {
        setHint(null);
        onText(text);
      } else {
        setHint("Didn't catch that — try again.");
      }
    } catch (err) {
      if (!(err instanceof DOMException && err.name === "AbortError")) {
        setHint(err instanceof Error ? err.message : String(err));
      }
    } finally {
      mic.close();
      micRef.current = null;
      stopRef.current = null;
      setState("idle");
    }
  }

  const label =
    state === "recording" ? "Stop (or just pause talking)" : state === "working" ? "Transcribing…" : "Dictate (voice input)";
  return (
    <span style={{ display: "flex", alignItems: "center", gap: 6 }}>
      {hint && (
        <span
          style={{ fontSize: 11, color: "var(--x-warn)", maxWidth: 220, overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}
          title={hint}
        >
          {hint}
        </span>
      )}
      {state === "recording" && (
        <span style={{ display: "flex", alignItems: "center", gap: 6 }}>
          <Waveform levels={levels} />
          <span style={{ fontSize: 11, color: "var(--x-text)", fontVariantNumeric: "tabular-nums" }}>{formatClock(elapsed)}</span>
        </span>
      )}
      {state === "working" && !hint && <span style={{ fontSize: 11, color: "var(--x-text-2)" }}>Transcribing…</span>}
      <button
        onClick={() => (state === "recording" ? stopRef.current?.() : void start())}
        disabled={disabled || state === "working"}
        title={label}
        aria-label={label}
        style={{
          width: 28,
          height: 28,
          borderRadius: "50%",
          border: state === "recording" ? "none" : "1px solid var(--x-border-strong)",
          background: state === "recording" ? "#c0392b" : "transparent",
          color: "var(--x-text)",
          cursor: disabled || state === "working" ? "default" : "pointer",
          fontSize: 13,
          display: "flex",
          alignItems: "center",
          justifyContent: "center",
          flexShrink: 0,
        }}
      >
        {state === "recording" ? <StopIcon /> : state === "working" ? "…" : <MicIcon />}
      </button>
    </span>
  );
}
