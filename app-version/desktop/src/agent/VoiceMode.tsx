import { useEffect, useRef, useState } from "react";
import { speak, transcribeAudio, transcribeStatus, ttsStatus } from "../lib/api";
import { MicStream, takeSentences, toSpeakableText } from "../lib/voiceRecorder";

/** One spoken exchange: send `text` as the user's message (in voice style) and report the
 * reply's text as it streams; resolves when the reply is complete. */
export type VoiceTurn = (text: string, onTextDelta: (delta: string) => void) => Promise<void>;

type Phase = "starting" | "listening" | "transcribing" | "thinking" | "speaking" | "error";

const END_OF_TURN_SILENCE_MS = 1100;
const MAX_TURN_MS = 60 * 1000;
const BARGE_IN_MS = 400;

/** Speaks streamed reply text sentence by sentence, starting before the reply is complete. */
class SentenceSpeaker {
  private buffer = "";
  private chain: Promise<void> = Promise.resolve();
  private readonly abort = new AbortController();
  private audio: HTMLAudioElement | null = null;
  cancelled = false;

  constructor(
    private readonly language: string | undefined,
    private readonly onSpeaking: () => void,
    private readonly onError: (message: string) => void,
  ) {}

  push(delta: string): void {
    this.buffer += delta;
    const { sentences, rest } = takeSentences(this.buffer);
    this.buffer = rest;
    sentences.forEach((s) => this.enqueue(s));
  }

  /** Speaks what's left; resolves once everything queued has been played (or cancelled). */
  finish(): Promise<void> {
    this.enqueue(this.buffer);
    this.buffer = "";
    return this.chain;
  }

  cancel(): void {
    this.cancelled = true;
    this.abort.abort();
    this.audio?.pause();
  }

  private enqueue(raw: string): void {
    const text = toSpeakableText(raw);
    if (!text || this.cancelled) return;
    // Synthesize right away (agent-core works through them in order) while earlier
    // sentences are still playing.
    const wav = speak(text, this.language, this.abort.signal);
    wav.catch(() => {});
    this.chain = this.chain.then(async () => {
      if (this.cancelled) return;
      let blob: Blob;
      try {
        blob = await wav;
      } catch (err) {
        if (!this.cancelled) this.onError(err instanceof Error ? err.message : String(err));
        return;
      }
      if (this.cancelled) return;
      await this.play(blob);
    });
  }

  private play(blob: Blob): Promise<void> {
    const url = URL.createObjectURL(blob);
    const audio = new Audio(url);
    this.audio = audio;
    return new Promise<void>((resolve) => {
      const done = () => {
        URL.revokeObjectURL(url);
        this.abort.signal.removeEventListener("abort", done);
        resolve();
      };
      audio.onended = done;
      audio.onerror = done;
      this.abort.signal.addEventListener("abort", done);
      this.onSpeaking();
      audio.play().catch(done);
    });
  }
}

function Orb({ level, phase }: { level: number; phase: Phase }) {
  const color =
    phase === "listening" ? "#4f8cff" : phase === "speaking" ? "#7c5cff" : phase === "error" ? "#c0392b" : "#6b7280";
  const scale = phase === "listening" || phase === "speaking" ? 1 + level * 0.6 : 1;
  return (
    <div
      aria-hidden="true"
      style={{
        width: 72,
        height: 72,
        borderRadius: "50%",
        margin: "4px auto 12px",
        background: `radial-gradient(circle at 35% 35%, #ffffff55, ${color})`,
        boxShadow: `0 0 ${12 + level * 40}px ${color}`,
        transform: `scale(${scale})`,
        transition: "transform 80ms linear, box-shadow 80ms linear, background 300ms",
        animation: phase === "thinking" || phase === "transcribing" || phase === "starting" ? "xone-pulse 1.2s ease-in-out infinite" : undefined,
      }}
    />
  );
}

const PHASE_TEXT: Record<Phase, string> = {
  starting: "Starting…",
  listening: "Listening…",
  transcribing: "Got it…",
  thinking: "Thinking…",
  speaking: "Speaking — talk or tap Interrupt to cut in",
  error: "Something went wrong",
};

/** Hands-free voice conversation, like ChatGPT Voice / Gemini Live: listen until the user
 * pauses, send, read the reply aloud as it arrives, listen again. Anything that would
 * send something for the user (email, Telegram, forms) still waits for a click in chat. */
export default function VoiceMode({
  onTurn,
  onStopReply,
  onClose,
}: {
  onTurn: VoiceTurn;
  onStopReply: () => void;
  onClose: () => void;
}) {
  const [phase, setPhase] = useState<Phase>("starting");
  const [level, setLevel] = useState(0);
  const [heard, setHeard] = useState("");
  const [reply, setReply] = useState("");
  const [note, setNote] = useState<string | null>(null);
  const [bargeIn, setBargeIn] = useState(true);
  const bargeInRef = useRef(bargeIn);
  bargeInRef.current = bargeIn;
  const interruptRef = useRef<(() => void) | null>(null);
  const turnRef = useRef(onTurn);
  turnRef.current = onTurn;
  const stopReplyRef = useRef(onStopReply);
  stopReplyRef.current = onStopReply;

  useEffect(() => {
    let closed = false;
    let mic: MicStream | null = null;
    let cancelRecording: (() => void) | null = null;
    let speaker: SentenceSpeaker | null = null;
    const voicesChecked = new Set<string>();

    async function run() {
      try {
        mic = await MicStream.open();
      } catch (err) {
        setPhase("error");
        setNote(err instanceof Error ? `Microphone unavailable: ${err.message}` : "Microphone unavailable.");
        return;
      }
      transcribeStatus()
        .then((s) => !s.downloaded && setNote("First use: downloading the speech model (~460 MB)…"))
        .catch(() => {});

      while (!closed) {
        setPhase("listening");
        setLevel(0);
        const recording = mic.record({ silenceMs: END_OF_TURN_SILENCE_MS, maxMs: MAX_TURN_MS, onLevel: setLevel });
        cancelRecording = recording.cancel;
        let result;
        try {
          result = await recording.done;
        } catch {
          return; // cancelled: voice mode closed
        }
        cancelRecording = null;
        if (closed) return;
        if (!result.hadSpeech) continue;

        setPhase("transcribing");
        setLevel(0);
        let text = "";
        let language: string | undefined;
        try {
          ({ text, language } = await transcribeAudio(result.blob, { fast: true }));
        } catch (err) {
          setNote(err instanceof Error ? err.message : String(err));
          continue;
        }
        if (closed) return;
        text = text.trim();
        if (!text) continue;
        setNote(null);
        setHeard(text);
        setReply("");

        if (language && !voicesChecked.has(language)) {
          voicesChecked.add(language);
          ttsStatus(language)
            .then((s) => !s.downloaded && setNote(`First reply in this language: downloading a voice (~60 MB)…`))
            .catch(() => {});
        }

        setPhase("thinking");
        const turnSpeaker = new SentenceSpeaker(
          language,
          () => !turnSpeaker.cancelled && setPhase("speaking"),
          (message) => setNote(`Couldn't speak the reply: ${message}`),
        );
        speaker = turnSpeaker;
        const interrupt = () => {
          if (turnSpeaker.cancelled) return;
          turnSpeaker.cancel();
          stopReplyRef.current();
        };
        interruptRef.current = interrupt;
        const stopWatching = mic.watchForSpeech(
          BARGE_IN_MS,
          () => bargeInRef.current && interrupt(),
          (l) => setLevel(l * 0.5),
        );
        try {
          await turnRef.current(text, (delta) => {
            setReply((prev) => prev + delta);
            turnSpeaker.push(delta);
          });
          await turnSpeaker.finish();
        } catch (err) {
          if (!turnSpeaker.cancelled) setNote(err instanceof Error ? err.message : String(err));
        } finally {
          stopWatching();
          interruptRef.current = null;
          speaker = null;
        }
      }
    }

    void run();
    return () => {
      closed = true;
      cancelRecording?.();
      speaker?.cancel();
      (mic as MicStream | null)?.close();
    };
  }, []);

  function end() {
    interruptRef.current?.();
    onClose();
  }

  const canInterrupt = phase === "thinking" || phase === "speaking";
  return (
    <div
      role="dialog"
      aria-label="Voice mode"
      style={{
        position: "fixed",
        left: "50%",
        bottom: 96,
        transform: "translateX(-50%)",
        width: 380,
        maxWidth: "calc(100vw - 32px)",
        background: "rgba(20, 22, 28, 0.96)",
        border: "1px solid var(--x-border-strong)",
        borderRadius: 16,
        boxShadow: "0 12px 40px rgba(0,0,0,0.5)",
        padding: "16px 18px 14px",
        color: "var(--x-text)",
        zIndex: 50,
        textAlign: "center",
      }}
    >
      <div style={{ fontSize: 12, letterSpacing: 0.5, color: "var(--x-text-2)", marginBottom: 6 }}>VOICE MODE</div>
      <Orb level={level} phase={phase} />
      <div style={{ fontSize: 14, fontWeight: 600, minHeight: 20 }}>{PHASE_TEXT[phase]}</div>
      {heard && (
        <div style={{ fontSize: 13, color: "var(--x-info)", marginTop: 10, textAlign: "left" }}>
          <span style={{ color: "var(--x-text-2)" }}>You: </span>
          {heard}
        </div>
      )}
      {reply && (
        <div
          style={{ fontSize: 13, color: "var(--x-text)", marginTop: 6, textAlign: "left", maxHeight: 96, overflow: "auto" }}
        >
          <span style={{ color: "var(--x-text-2)" }}>XMANDE: </span>
          {toSpeakableText(reply)}
        </div>
      )}
      {note && <div style={{ fontSize: 12, color: "var(--x-warn)", marginTop: 8 }}>{note}</div>}
      <div style={{ display: "flex", justifyContent: "center", gap: 8, marginTop: 14, alignItems: "center" }}>
        <button onClick={() => interruptRef.current?.()} disabled={!canInterrupt}>
          Interrupt
        </button>
        <button onClick={end} style={{ background: "#c0392b", color: "white", border: "none" }}>
          End
        </button>
      </div>
      <label style={{ display: "flex", gap: 6, justifyContent: "center", alignItems: "center", fontSize: 11, color: "var(--x-text-2)", marginTop: 10 }}>
        <input type="checkbox" checked={bargeIn} onChange={(e) => setBargeIn(e.target.checked)} />
        Interrupt by speaking
      </label>
      <div style={{ fontSize: 11, color: "var(--x-muted)", marginTop: 6 }}>
        Sending email, messages or forms still needs your click in the chat.
      </div>
    </div>
  );
}
