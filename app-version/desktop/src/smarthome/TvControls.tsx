/**
 * Remote-control buttons for a Home Assistant media player (a smart TV, a streaming box, a
 * speaker): power, volume, mute, play/pause, and its input or app list (source_list).
 * Everything here is an everyday low-risk action, sent straight away.
 */
import { type CSSProperties, useState } from "react";
import { type SmartHomeEntity, callSmartHomeService } from "../lib/api";

const btn: CSSProperties = {
  background: "var(--x-l4)",
  border: "none",
  color: "var(--x-text)",
  borderRadius: 8,
  padding: "5px 9px",
  fontSize: 12,
  cursor: "pointer",
};

/** "on · HDMI 1 · 23 %" / "off" — what the TV is doing, in a few words. */
export function tvSummary(tv: SmartHomeEntity): string {
  const a = tv.attributes ?? {};
  if (tv.state === "off" || tv.state === "unavailable" || tv.state === "standby") return tv.state;
  const parts = [tv.state];
  const now = (a.media_title as string) || (a.app_name as string) || (a.source as string);
  if (now) parts.push(now);
  if (a.is_volume_muted) parts.push("muted");
  else if (typeof a.volume_level === "number") parts.push(`${Math.round(a.volume_level * 100)} %`);
  return parts.join(" · ");
}

export default function TvControls({ tv, onChanged, compact = false }: { tv: SmartHomeEntity; onChanged: () => void; compact?: boolean }) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const a = tv.attributes ?? {};
  const off = tv.state === "off" || tv.state === "standby";
  const unavailable = tv.state === "unavailable";
  const sources = Array.isArray(a.source_list) ? (a.source_list as unknown[]).map(String) : [];
  const volume = typeof a.volume_level === "number" ? a.volume_level : null;

  async function call(service: string, data: Record<string, unknown> = {}) {
    setBusy(true);
    setError(null);
    try {
      await callSmartHomeService("media_player", service, tv.entity_id, data);
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(false);
      onChanged();
    }
  }

  return (
    <div style={{ display: "flex", flexDirection: "column", gap: 6 }}>
      <div style={{ display: "flex", gap: 5, flexWrap: "wrap", alignItems: "center" }}>
        <button
          type="button"
          style={{ ...btn, background: off ? btn.background : "var(--x-tint-success)", color: off ? btn.color : "var(--x-success)" }}
          disabled={busy || unavailable}
          title={off ? "Turn on" : "Turn off"}
          onClick={() => void call(off ? "turn_on" : "turn_off")}
        >
          ⏻
        </button>
        {!off && !unavailable && (
          <>
            <button type="button" style={btn} disabled={busy} title="Volume down" onClick={() => void call("volume_down")}>
              🔉
            </button>
            <button type="button" style={btn} disabled={busy} title="Volume up" onClick={() => void call("volume_up")}>
              🔊
            </button>
            <button type="button" style={btn} disabled={busy} title={a.is_volume_muted ? "Unmute" : "Mute"} onClick={() => void call("volume_mute", { is_volume_muted: !a.is_volume_muted })}>
              {a.is_volume_muted ? "🔈" : "🔇"}
            </button>
            <button type="button" style={btn} disabled={busy} title="Play / pause" onClick={() => void call("media_play_pause")}>
              ⏯
            </button>
            {sources.length > 0 && (
              <select
                style={{ ...btn, maxWidth: compact ? 120 : 170 }}
                value={(a.source as string) ?? ""}
                disabled={busy}
                title="Input or app"
                onChange={(e) => void call("select_source", { source: e.target.value })}
              >
                {!a.source && <option value="">Input / app…</option>}
                {sources.map((s) => (
                  <option key={s} value={s}>
                    {s}
                  </option>
                ))}
              </select>
            )}
          </>
        )}
      </div>
      {!compact && !off && volume !== null && (
        <label style={{ display: "flex", gap: 8, alignItems: "center", fontSize: 11, color: "var(--x-text-2)" }}>
          Volume
          <input
            type="range"
            min={0}
            max={100}
            key={Math.round(volume * 100)}
            defaultValue={Math.round(volume * 100)}
            disabled={busy}
            onMouseUp={(e) => void call("volume_set", { volume_level: Number((e.target as HTMLInputElement).value) / 100 })}
            onKeyUp={(e) => void call("volume_set", { volume_level: Number((e.target as HTMLInputElement).value) / 100 })}
            style={{ flex: 1 }}
          />
        </label>
      )}
      {error && <div style={{ fontSize: 11, color: "var(--x-danger)" }}>{error}</div>}
    </div>
  );
}
