/**
 * TV & Cast in the Actuators popup: pick a TV (Chromecast / Google TV), present a file or play
 * a link, and — while something is on — a remote: ◀ ▶ with the slide number, the speaker's
 * notes and a talk timer for presentations; pause/play and volume for videos; Stop.
 */
import { type CSSProperties, useCallback, useEffect, useState } from "react";
import { type CastDevice, type CastStatus, castControl, castStatus, clock, listCastDevices, startCast, errorText, stopCast } from "../lib/castApi";
import { outViewCastStopped } from "../lib/shareView";

const chip: CSSProperties = { background: "var(--x-l4)", border: "none", color: "var(--x-text)", borderRadius: 8, padding: "6px 10px", fontSize: 12, cursor: "pointer" };
const big: CSSProperties = { ...chip, fontSize: 16, padding: "8px 16px" };
const red: CSSProperties = { ...chip, background: "#c5221f", color: "#fff", fontWeight: 600 };
const field: CSSProperties = { flex: 1, minWidth: 0, boxSizing: "border-box", background: "var(--x-l2)", color: "var(--x-text)", border: "1px solid var(--x-border-strong)", borderRadius: 6, padding: "5px 8px", fontSize: 12 };

export function CastRemote({ status, onChange }: { status: CastStatus; onChange: (s: CastStatus | null) => void }) {
  const [error, setError] = useState<string | null>(null);
  const act = (p: Promise<CastStatus>) =>
    p
      .then((s) => {
        setError(null);
        onChange(s.stopped ? null : { ...s, active: true });
      })
      .catch((err) => setError(errorText(err)));

  const target = status.target_minutes ? status.target_minutes * 60 : null;
  const elapsed = status.elapsed_s ?? 0;
  const late = target !== null && elapsed > target;

  return (
    <div style={{ display: "flex", flexDirection: "column", gap: 8 }}>
      <div style={{ fontSize: 12 }}>
        📺 <strong>{status.title}</strong> <span style={{ color: "var(--x-text-2)" }}>on {status.device?.name}</span>
      </div>
      {status.kind === "outview" ? (
        <div style={{ fontSize: 12, color: "var(--x-text-2)", lineHeight: 1.5 }}>
          The TV shows this document's Out-View and follows its viewer in XMANDE: turn pages and scroll there. ⏱ {clock(elapsed)}
          {target !== null && <> / {clock(target)}</>}
        </div>
      ) : status.kind === "slides" ? (
        <>
          <div style={{ display: "flex", gap: 8, alignItems: "center" }}>
            <button type="button" style={big} title="Previous slide" disabled={status.slide === 1} onClick={() => act(castControl("previous"))}>
              ◀
            </button>
            <span style={{ fontSize: 15, fontWeight: 600, minWidth: 64, textAlign: "center" }}>
              {status.slide} / {status.slides}
            </span>
            <button type="button" style={big} title="Next slide" disabled={status.slide === status.slides} onClick={() => act(castControl("next"))}>
              ▶
            </button>
            <span style={{ flex: 1 }} />
            <span style={{ fontSize: 13, fontVariantNumeric: "tabular-nums", color: late ? "var(--x-danger)" : "var(--x-text)" }} title="Time spent / planned">
              ⏱ {clock(elapsed)}
              {target !== null && <span style={{ color: "var(--x-text-2)" }}> / {clock(target)}</span>}
            </span>
          </div>
          {status.notes ? (
            <div style={{ fontSize: 12, lineHeight: 1.5, background: "var(--x-l2)", borderRadius: 8, padding: "8px 10px", maxHeight: 120, overflowY: "auto", whiteSpace: "pre-wrap" }}>
              {status.notes}
            </div>
          ) : (
            <div style={{ fontSize: 11, color: "var(--x-text-2)" }}>No speaker notes on this slide.</div>
          )}
          {status.next_preview && <div style={{ fontSize: 11, color: "var(--x-text-2)" }}>Next: {status.next_preview}</div>}
          <div style={{ display: "flex", gap: 6, alignItems: "center", fontSize: 11, color: "var(--x-text-2)", flexWrap: "wrap" }}>
            Turn slides by themselves:
            {[0, 30, 60].map((s) => (
              <button
                key={s}
                type="button"
                style={{ ...chip, padding: "3px 8px", background: (status.auto_seconds ?? 0) === s ? "#8ab4f8" : chip.background, color: (status.auto_seconds ?? 0) === s ? "#202124" : chip.color }}
                onClick={() => act(castControl("auto", s))}
              >
                {s === 0 ? "Off" : `${s} s`}
              </button>
            ))}
          </div>
          {status.rendered_with === "text" && (
            <div style={{ fontSize: 11, color: "var(--x-warn)" }}>Shown as plain text: install PowerPoint or LibreOffice for the real slide design.</div>
          )}
        </>
      ) : (
        <div style={{ display: "flex", gap: 8, alignItems: "center" }}>
          <button type="button" style={big} onClick={() => act(castControl(status.paused ? "play" : "pause"))}>
            {status.paused ? "▶" : "⏸"}
          </button>
          <span style={{ fontSize: 12, color: "var(--x-text-2)" }}>{status.kind === "youtube" ? "YouTube" : "Video"} · {clock(elapsed)}</span>
        </div>
      )}
      <div style={{ display: "flex", gap: 8, alignItems: "center" }}>
        <span style={{ fontSize: 11, color: "var(--x-text-2)" }}>Volume</span>
        <input type="range" min={0} max={100} defaultValue={40} style={{ flex: 1 }} onMouseUp={(e) => act(castControl("volume", Number((e.target as HTMLInputElement).value) / 100))} />
        <button
          type="button"
          style={red}
          onClick={() =>
            void stopCast()
              .then(() => {
                outViewCastStopped();
                onChange(null);
              })
              .catch((err) => setError(errorText(err)))
          }
        >
          ■ Stop
        </button>
      </div>
      {error && <div style={{ fontSize: 12, color: "var(--x-danger)" }}>{error}</div>}
    </div>
  );
}

export default function CastSection({ open }: { open: boolean }) {
  const [devices, setDevices] = useState<CastDevice[] | null>(null);
  const [device, setDevice] = useState("");
  const [status, setStatus] = useState<CastStatus | null>(null);
  const [link, setLink] = useState("");
  const [minutes, setMinutes] = useState("");
  const [message, setMessage] = useState<{ text: string; error?: boolean } | null>(null);
  const [busy, setBusy] = useState(false);

  const look = useCallback((refresh = false) => {
    setDevices(null);
    listCastDevices(refresh)
      .then((d) => {
        const list = Array.isArray(d) ? d : [];
        setDevices(list);
        setDevice((cur) => cur || list[0]?.name || "");
      })
      .catch((err) => {
        setDevices([]);
        setMessage({ text: errorText(err), error: true });
      });
  }, []);

  useEffect(() => {
    if (!open) return;
    castStatus()
      .then((s) => setStatus(s.active ? s : null))
      .catch(() => setStatus(null));
    look();
  }, [open, look]);

  // While something is on, keep the slide number, notes and timer fresh.
  useEffect(() => {
    if (!open || !status) return;
    const t = setInterval(() => {
      castStatus()
        .then((s) => setStatus(s.active ? s : null))
        .catch(() => undefined);
    }, 1000);
    return () => clearInterval(t);
  }, [open, status !== null]);

  async function start(req: { path?: string; url?: string }) {
    setBusy(true);
    setMessage(null);
    try {
      const target = Number(minutes);
      const s = await startCast({ ...req, device: device || undefined, target_minutes: target > 0 ? target : undefined });
      setStatus({ ...s, active: true });
      setLink("");
    } catch (err) {
      setMessage({ text: errorText(err), error: true });
    } finally {
      setBusy(false);
    }
  }

  if (status) {
    return (
      <div style={{ padding: "4px 16px 12px" }}>
        <CastRemote status={status} onChange={setStatus} />
      </div>
    );
  }

  return (
    <div style={{ padding: "4px 16px 12px", display: "flex", flexDirection: "column", gap: 8 }}>
      {devices === null ? (
        <div style={{ fontSize: 12, color: "var(--x-text-2)" }}>Looking for TVs…</div>
      ) : devices.length === 0 ? (
        <div style={{ display: "flex", alignItems: "center", gap: 10 }}>
          <span style={{ flex: 1, fontSize: 12, color: "var(--x-text-2)" }}>No Chromecast or Google TV found. It must be on, on the same Wi-Fi as this PC.</span>
          <button type="button" style={chip} onClick={() => look(true)}>
            Look again
          </button>
        </div>
      ) : (
        <>
          <div style={{ display: "flex", gap: 6, alignItems: "center" }}>
            <span style={{ fontSize: 12 }}>TV</span>
            <select style={{ ...field, flex: 1 }} value={device} onChange={(e) => setDevice(e.target.value)}>
              {devices.map((d) => (
                <option key={d.uuid} value={d.name}>
                  {d.name}
                  {d.model ? ` (${d.model})` : ""}
                </option>
              ))}
            </select>
            <button type="button" style={{ ...chip, padding: "4px 8px" }} title="Look again" onClick={() => look(true)}>
              ↻
            </button>
          </div>
          <div style={{ display: "flex", gap: 6, alignItems: "center" }}>
            <button
              type="button"
              style={{ ...chip, background: "#8ab4f8", color: "#202124", fontWeight: 600 }}
              disabled={busy}
              onClick={() =>
                void window.xone.selectFile().then((path) => {
                  if (path) void start({ path });
                })
              }
            >
              {busy ? "Starting…" : "Present a file…"}
            </button>
            <span style={{ fontSize: 11, color: "var(--x-text-2)" }}>Talk length</span>
            <input style={{ ...field, flex: "0 0 48px" }} placeholder="min" value={minutes} onChange={(e) => setMinutes(e.target.value.replace(/[^\d.]/g, ""))} />
          </div>
          <div style={{ fontSize: 11, color: "var(--x-text-2)" }}>Markdown decks, PDF, PowerPoint, or a video file.</div>
          <div style={{ display: "flex", gap: 6 }}>
            <input style={field} placeholder="…or a video / YouTube link" value={link} onChange={(e) => setLink(e.target.value)} />
            <button type="button" style={chip} disabled={busy || !/^https?:\/\//.test(link.trim())} onClick={() => void start({ url: link.trim() })}>
              Play
            </button>
          </div>
        </>
      )}
      {message && <div style={{ fontSize: 12, color: message.error ? "var(--x-danger)" : "var(--x-success)" }}>{message.text}</div>}
    </div>
  );
}
