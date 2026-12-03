/**
 * The Welcome window: XMANDE's first window of a launch, shown when the user first moves the
 * mouse, clicks, touches or types.
 *
 * - First launch of the day: "Selamat pagi, <name> …" with today's tasks (due tasks, events, and
 *   the unread emails that ask something of the user), summarized and spoken aloud, ending with
 *   "what can I help with?".
 * - Later launches the same day: just "Selamat datang kembali, <name>", spoken.
 *
 * The voice plays at most at half of the device volume (welcomeSettings.ts).
 */
import { type CSSProperties, useCallback, useEffect, useRef, useState } from "react";
import { loadLlmConfig, speak } from "../lib/api";
import { listEventsForDate } from "../lib/calendar";
import { type Briefing, briefingToday } from "../lib/schedulesApi";
import { rememberName, rememberedName, todayStr, welcomeVoiceOn, welcomeVolume } from "./welcomeSettings";

const BRIEFING_TIMEOUT_MS = 25_000;

const STYLE = `
@keyframes xw-fade { from { opacity: 0 } to { opacity: 1 } }
@keyframes xw-rise { from { opacity: 0; transform: translateY(18px) scale(.98) } to { opacity: 1; transform: none } }
@keyframes xw-spin { to { transform: rotate(360deg) } }
@keyframes xw-pulse { 0%,100% { transform: scale(1) } 50% { transform: scale(1.08) } }
@keyframes xw-bar { 0%,100% { transform: scaleY(.25) } 50% { transform: scaleY(1) } }
@keyframes xw-item { from { opacity: 0; transform: translateX(-8px) } to { opacity: 1; transform: none } }
.xw-orb { position: relative; width: 96px; height: 96px; border-radius: 50%;
  background: radial-gradient(circle at 35% 30%, #fff8 0, #fff0 30%), conic-gradient(from 0deg, #8ab4f8, #c58af9, #f28b82, #fdd663, #81c995, #8ab4f8);
  filter: saturate(1.2); box-shadow: 0 0 60px #8ab4f855, 0 0 120px #c58af933; }
.xw-orb::after { content: ""; position: absolute; inset: 7px; border-radius: 50%; background: radial-gradient(circle at 40% 35%, #2a2d3a, #12131a 70%); }
.xw-orb.thinking { animation: xw-spin 2.4s linear infinite; }
.xw-orb.speaking { animation: xw-pulse 1.1s ease-in-out infinite; }
.xw-bars { position: absolute; inset: 0; display: flex; align-items: center; justify-content: center; gap: 4px; z-index: 1; }
.xw-bars span { width: 5px; height: 30px; border-radius: 3px; background: linear-gradient(#8ab4f8, #c58af9); animation: xw-bar .9s ease-in-out infinite; }
.xw-bars span:nth-child(2) { animation-delay: .15s } .xw-bars span:nth-child(3) { animation-delay: .3s }
.xw-bars span:nth-child(4) { animation-delay: .45s } .xw-bars span:nth-child(5) { animation-delay: .6s }
.xw-chip { animation: xw-item .4s ease both; }
`;

const backdrop: CSSProperties = {
  position: "fixed",
  inset: 0,
  zIndex: 3000,
  display: "flex",
  alignItems: "center",
  justifyContent: "center",
  background: "radial-gradient(ellipse at 30% 20%, rgba(138,180,248,.18), transparent 55%), radial-gradient(ellipse at 75% 80%, rgba(197,138,249,.16), transparent 55%), rgba(8,9,14,.62)",
  backdropFilter: "blur(14px)",
  animation: "xw-fade .35s ease",
};
const card: CSSProperties = {
  width: 580,
  maxWidth: "calc(100vw - 40px)",
  maxHeight: "calc(100vh - 40px)",
  overflowY: "auto",
  borderRadius: 28,
  padding: "34px 36px 28px",
  background: "linear-gradient(160deg, rgba(40,42,52,.86), rgba(22,23,30,.9))",
  border: "1px solid rgba(255,255,255,.09)",
  boxShadow: "0 30px 80px rgba(0,0,0,.55)",
  color: "#e8eaed",
  display: "flex",
  flexDirection: "column",
  alignItems: "center",
  gap: 16,
  textAlign: "center",
  animation: "xw-rise .5s cubic-bezier(.2,.8,.2,1)",
};
const pill: CSSProperties = {
  background: "rgba(255,255,255,.07)",
  border: "1px solid rgba(255,255,255,.1)",
  color: "#e8eaed",
  borderRadius: 999,
  padding: "8px 16px",
  fontSize: 13,
  cursor: "pointer",
};

function hello(now: Date): string {
  const h = now.getHours();
  return h < 11 ? "Selamat pagi" : h < 15 ? "Selamat siang" : h < 18 ? "Selamat sore" : "Selamat malam";
}

export default function WelcomeWindow({
  mode,
  fallbackName: rawFallbackName,
  onClose,
  onOpenApp,
}: {
  mode: "first" | "again";
  fallbackName: string;
  onClose: () => void;
  onOpenApp: (app: "tasks" | "email" | "calendar") => void;
}) {
  // A username like "laode" reads and sounds better as "Laode".
  const fallbackName = rawFallbackName ? rawFallbackName.charAt(0).toUpperCase() + rawFallbackName.slice(1) : "";
  const [briefing, setBriefing] = useState<Briefing | null>(null);
  const [state, setState] = useState<"thinking" | "speaking" | "idle">(mode === "first" ? "thinking" : "idle");
  const [muted, setMuted] = useState(() => !welcomeVoiceOn());
  const audioRef = useRef<HTMLAudioElement | null>(null);
  const urlRef = useRef<string | null>(null);
  const closedRef = useRef(false);
  const now = new Date();
  const name = briefing?.name || rememberedName() || fallbackName;
  const dateLabel = now.toLocaleDateString("id-ID", { weekday: "long", day: "numeric", month: "long", year: "numeric" });

  const stopVoice = useCallback(() => {
    audioRef.current?.pause();
    audioRef.current = null;
    if (urlRef.current) URL.revokeObjectURL(urlRef.current);
    urlRef.current = null;
  }, []);

  const close = useCallback(() => {
    if (closedRef.current) return;
    closedRef.current = true;
    stopVoice();
    onClose();
  }, [onClose, stopVoice]);

  const say = useCallback(
    async (text: string, then?: () => void) => {
      if (muted || !text.trim()) {
        setState("idle");
        then?.();
        return;
      }
      try {
        const blob = await speak(text, "id");
        if (closedRef.current) return;
        stopVoice();
        const url = URL.createObjectURL(blob);
        urlRef.current = url;
        const audio = new Audio(url);
        audio.volume = welcomeVolume(); // never above half of the device volume
        audioRef.current = audio;
        audio.onended = () => {
          setState("idle");
          then?.();
        };
        setState("speaking");
        await audio.play();
      } catch {
        setState("idle");
        then?.();
      }
    },
    [muted, stopVoice],
  );

  // First launch today: fetch and speak the briefing. Later launches: a short welcome back.
  useEffect(() => {
    if (mode === "again") {
      const who = rememberedName() || fallbackName;
      void say(`Selamat datang kembali${who ? `, ${who}` : ""}. Ada yang bisa saya bantu?`, () => setTimeout(close, 2500));
      return;
    }
    const llm = loadLlmConfig();
    const events = listEventsForDate(todayStr()).map((e) => ({ time: e.time ?? "", title: e.title }));
    const timeout = new Promise<null>((resolve) => setTimeout(() => resolve(null), BRIEFING_TIMEOUT_MS));
    void Promise.race([briefingToday({ provider: llm.provider, model: llm.model, events, language: "id", name: fallbackName }).catch(() => null), timeout]).then(
      (b) => {
        if (closedRef.current) return;
        const result: Briefing = b ?? {
          spoken: `${hello(new Date())}${fallbackName ? `, ${fallbackName}` : ""}. Selamat datang di XMANDE. Apa yang bisa saya bantu?`,
          highlights: [],
          name: fallbackName,
          greeting: hello(new Date()),
          source: "template",
          counts: { tasks: 0, events: 0, emails: null },
          tasks: [],
          events: [],
        };
        if (result.name) rememberName(result.name);
        setBriefing(result);
        void say(result.spoken);
      },
    );
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => e.key === "Escape" && close();
    window.addEventListener("keydown", onKey);
    return () => {
      window.removeEventListener("keydown", onKey);
      stopVoice();
    };
  }, [close, stopVoice]);

  const orb = (
    <div className={`xw-orb ${state === "thinking" ? "thinking" : state === "speaking" ? "speaking" : ""}`}>
      {state === "speaking" && (
        <div className="xw-bars" aria-hidden="true">
          <span />
          <span />
          <span />
          <span />
          <span />
        </div>
      )}
    </div>
  );

  return (
    <div style={backdrop} onMouseDown={(e) => e.target === e.currentTarget && close()} role="dialog" aria-label="Welcome to XMANDE">
      <style>{STYLE}</style>
      <div style={{ ...card, ...(mode === "again" ? { width: 440, padding: "28px 30px 22px" } : {}) }}>
        {orb}
        <div>
          <div style={{ fontSize: 13, color: "#9aa0a6", letterSpacing: 0.3 }}>{dateLabel}</div>
          <div
            style={{
              fontSize: mode === "first" ? 30 : 24,
              fontWeight: 700,
              marginTop: 6,
              background: "linear-gradient(90deg, #8ab4f8, #c58af9 55%, #f28b82)",
              WebkitBackgroundClip: "text",
              color: "transparent",
            }}
          >
            {mode === "first" ? `${briefing?.greeting || hello(now)}${name ? `, ${name}` : ""}` : `Selamat datang kembali${name ? `, ${name}` : ""}`}
          </div>
        </div>

        {mode === "first" && (
          <>
            {!briefing ? (
              <div style={{ fontSize: 14, color: "#9aa0a6" }}>Menyiapkan ringkasan hari ini…</div>
            ) : (
              <>
                <div style={{ fontSize: 15, lineHeight: 1.65, color: "#d6d9de", maxWidth: 480 }}>{briefing.spoken}</div>
                {briefing.highlights.length > 0 && (
                  <div style={{ display: "flex", flexDirection: "column", gap: 8, width: "100%", textAlign: "left" }}>
                    {briefing.highlights.map((h, i) => (
                      <div
                        key={h}
                        className="xw-chip"
                        style={{
                          animationDelay: `${0.08 * i}s`,
                          background: "rgba(255,255,255,.05)",
                          border: "1px solid rgba(255,255,255,.07)",
                          borderRadius: 14,
                          padding: "10px 14px",
                          fontSize: 14,
                        }}
                      >
                        {h}
                      </div>
                    ))}
                  </div>
                )}
                <div style={{ display: "flex", gap: 8, flexWrap: "wrap", justifyContent: "center" }}>
                  <button type="button" style={pill} onClick={() => (close(), onOpenApp("tasks"))}>
                    ✅ Tasks{briefing.counts.tasks ? ` · ${briefing.counts.tasks}` : ""}
                  </button>
                  <button type="button" style={pill} onClick={() => (close(), onOpenApp("calendar"))}>
                    📅 Calendar{briefing.counts.events ? ` · ${briefing.counts.events}` : ""}
                  </button>
                  {briefing.counts.emails !== null && (
                    <button type="button" style={pill} onClick={() => (close(), onOpenApp("email"))}>
                      ✉️ Email · {briefing.counts.emails}
                    </button>
                  )}
                </div>
              </>
            )}
          </>
        )}

        <div style={{ display: "flex", gap: 10, alignItems: "center", marginTop: 4 }}>
          <button
            type="button"
            style={{ ...pill, background: "linear-gradient(90deg, #8ab4f8, #c58af9)", color: "#15161c", fontWeight: 700, border: "none", padding: "10px 26px" }}
            onClick={close}
            autoFocus
          >
            Mulai
          </button>
          <button
            type="button"
            style={{ ...pill, padding: "8px 12px" }}
            title={muted ? "Turn the voice on" : "Mute"}
            onClick={() => {
              if (!muted) stopVoice();
              setMuted(!muted);
              setState((s) => (s === "speaking" ? "idle" : s));
            }}
          >
            {muted ? "🔇" : "🔊"}
          </button>
        </div>
      </div>
    </div>
  );
}
