/**
 * Robot boats in the Actuators popup: status (battery, position, speed), Start after a short
 * checklist, Stop always one click, Keep position, Return home, a step pad and "go to a
 * point" once it's started.
 */
import { type CSSProperties, useEffect, useState } from "react";
import { type Boat, type BoatAction, boatCommand, boatStatus, deleteBoat, stopAllBoats } from "../lib/boatsApi";

const chip: CSSProperties = { background: "var(--x-l4)", border: "none", color: "var(--x-text)", borderRadius: 8, padding: "6px 10px", fontSize: 12, cursor: "pointer" };
const red: CSSProperties = { ...chip, background: "#c5221f", color: "#fff", fontWeight: 600 };
const key: CSSProperties = { ...chip, width: 40, height: 32, padding: 0, fontSize: 14 };
const field: CSSProperties = { width: 92, boxSizing: "border-box", background: "var(--x-l2)", color: "var(--x-text)", border: "1px solid var(--x-border-strong)", borderRadius: 6, padding: "4px 6px", fontSize: 12 };

const CHECKS = ["No swimmers or boats in its way", "I can see it, or track it on the map", "It's allowed to run here"];

function BoatRow({ boat, onChanged }: { boat: Boat; onChanged: () => void }) {
  const [status, setStatus] = useState<string | null>(null);
  const [checklist, setChecklist] = useState<boolean[] | null>(null);
  const [started, setStarted] = useState(false);
  const [stepM, setStepM] = useState(Math.min(5, boat.max_move_m));
  const [point, setPoint] = useState({ lat: "", lon: "" });
  const [confirm, setConfirm] = useState<"goto" | "remove" | null>(null);
  const [message, setMessage] = useState<{ text: string; error?: boolean } | null>(null);
  const [busy, setBusy] = useState(false);

  const load = () =>
    boatStatus(boat.id)
      .then((s) => {
        setStatus(s.text.replace(`${boat.name} — `, ""));
        if (s.armed) setStarted(true);
      })
      .catch((err) => setStatus(err instanceof Error ? err.message : String(err)));
  useEffect(() => {
    void load();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [boat.id]);

  const run = (action: BoatAction, extra?: { amount?: number; lat?: number; lon?: number }, after?: () => void) => {
    setBusy(true);
    boatCommand(boat.id, action, extra)
      .then((text) => {
        setMessage({ text });
        after?.();
      })
      .catch((err) => setMessage({ text: err instanceof Error ? err.message : String(err), error: true }))
      .finally(() => setBusy(false));
  };
  const lat = Number(point.lat);
  const lon = Number(point.lon);
  const pointOk = point.lat.trim() !== "" && point.lon.trim() !== "" && Math.abs(lat) <= 90 && Math.abs(lon) <= 180;

  return (
    <div style={{ display: "flex", flexDirection: "column", gap: 6 }}>
      <div style={{ display: "flex", alignItems: "baseline", gap: 6 }}>
        <span style={{ fontSize: 12, fontWeight: 600 }}>🚤 {boat.name}</span>
        <span style={{ flex: 1, fontSize: 11, color: "var(--x-text-2)", overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }} title={status ?? ""}>
          {status ?? "Checking…"}
        </span>
        <button type="button" style={{ ...chip, padding: "2px 6px", background: "transparent", color: "var(--x-text-2)" }} title="Refresh" onClick={() => void load()}>
          ↻
        </button>
        <button type="button" style={{ ...chip, padding: "2px 6px", background: "transparent", color: "var(--x-text-2)" }} title="Remove from XMANDE" onClick={() => setConfirm("remove")}>
          ✕
        </button>
      </div>

      <div style={{ display: "flex", gap: 6, flexWrap: "wrap" }}>
        <button type="button" style={chip} disabled={busy} onClick={() => setChecklist(CHECKS.map(() => false))}>
          ▶ Start
        </button>
        <button type="button" style={red} onClick={() => run("stop")}>
          ■ Stop
        </button>
        <button type="button" style={chip} disabled={busy} onClick={() => run("keep_position")}>
          ⚓ Keep position
        </button>
        <button type="button" style={chip} disabled={busy} onClick={() => run("return_home")}>
          🏠 Return home
        </button>
        <button type="button" style={chip} title="Stop and switch the motors off" onClick={() => run("disarm", undefined, () => setStarted(false))}>
          Motors off
        </button>
      </div>

      {checklist && (
        <div style={{ display: "flex", flexDirection: "column", gap: 4, fontSize: 12, background: "var(--x-l4)", borderRadius: 8, padding: "8px 10px" }}>
          <span>Before starting:</span>
          {CHECKS.map((c, i) => (
            <label key={c} style={{ display: "flex", gap: 6, alignItems: "center", cursor: "pointer" }}>
              <input type="checkbox" checked={checklist[i]} onChange={(e) => setChecklist(checklist.map((v, j) => (j === i ? e.target.checked : v)))} />
              {c}
            </label>
          ))}
          <span style={{ display: "flex", gap: 6, marginTop: 4 }}>
            <button
              type="button"
              style={{ ...chip, background: "#8ab4f8", color: "#202124" }}
              disabled={!checklist.every(Boolean) || busy}
              onClick={() => {
                setChecklist(null);
                run("start", undefined, () => {
                  setStarted(true);
                  void load();
                });
              }}
            >
              Start
            </button>
            <button type="button" style={chip} onClick={() => setChecklist(null)}>
              Cancel
            </button>
          </span>
        </div>
      )}

      {started && (
        <div style={{ display: "flex", gap: 14, alignItems: "flex-start", flexWrap: "wrap" }}>
          <div style={{ display: "grid", gridTemplateColumns: "repeat(3, 40px)", gap: 4 }} aria-label={`Steer ${boat.name}`}>
            <span />
            <button type="button" style={key} title={`Forward ${stepM} m`} disabled={busy} onClick={() => run("forward", { amount: stepM })}>
              ▲
            </button>
            <span />
            <button type="button" style={key} title={`Left ${stepM} m`} disabled={busy} onClick={() => run("left", { amount: stepM })}>
              ◀
            </button>
            <button type="button" style={{ ...key, background: "#c5221f", color: "#fff" }} title="Stop" onClick={() => run("stop")}>
              ■
            </button>
            <button type="button" style={key} title={`Right ${stepM} m`} disabled={busy} onClick={() => run("right", { amount: stepM })}>
              ▶
            </button>
            <span />
            <button type="button" style={key} title={`Back ${stepM} m`} disabled={busy} onClick={() => run("back", { amount: stepM })}>
              ▼
            </button>
            <span />
          </div>
          <div style={{ display: "flex", flexDirection: "column", gap: 6, fontSize: 11, color: "var(--x-text-2)" }}>
            <span style={{ display: "flex", gap: 6, alignItems: "center" }}>
              Each press:
              {[5, 10, 20].filter((v) => v <= boat.max_move_m).map((v) => (
                <label key={v} style={{ display: "flex", gap: 3, alignItems: "center", cursor: "pointer" }}>
                  <input type="radio" checked={stepM === v} onChange={() => setStepM(v)} />
                  {v} m
                </label>
              ))}
            </span>
            <span>Go to a point (within {boat.max_range_m} m):</span>
            <span style={{ display: "flex", gap: 4 }}>
              <input style={field} placeholder="Latitude" value={point.lat} onChange={(e) => setPoint({ ...point, lat: e.target.value })} />
              <input style={field} placeholder="Longitude" value={point.lon} onChange={(e) => setPoint({ ...point, lon: e.target.value })} />
              <button type="button" style={chip} disabled={!pointOk || busy} onClick={() => setConfirm("goto")}>
                Go
              </button>
            </span>
          </div>
        </div>
      )}

      {confirm && (
        <div style={{ display: "flex", alignItems: "center", gap: 8, fontSize: 12, background: "var(--x-l4)", borderRadius: 8, padding: "8px 10px" }}>
          <span style={{ flex: 1 }}>
            {confirm === "goto" ? `Send ${boat.name} to ${lat.toFixed(6)}, ${lon.toFixed(6)}? Is the way clear?` : `Remove ${boat.name} from XMANDE?`}
          </span>
          <button
            type="button"
            style={{ ...chip, background: "#8ab4f8", color: "#202124" }}
            onClick={() => {
              const what = confirm;
              setConfirm(null);
              if (what === "goto") run("goto", { lat, lon });
              else void deleteBoat(boat.id).then(onChanged).catch((err) => setMessage({ text: String(err), error: true }));
            }}
          >
            {confirm === "goto" ? "Go" : "Remove"}
          </button>
          <button type="button" style={chip} onClick={() => setConfirm(null)}>
            Cancel
          </button>
        </div>
      )}
      {message && <div style={{ fontSize: 12, color: message.error ? "var(--x-danger)" : "var(--x-success)" }}>{message.text}</div>}
    </div>
  );
}

export default function BoatsSection({ boats, onAdd, onChanged }: { boats: Boat[] | null; onAdd: () => void; onChanged: () => void }) {
  const [message, setMessage] = useState<string | null>(null);
  if (boats === null) return <div style={{ padding: "6px 16px 12px", fontSize: 12, color: "var(--x-text-2)" }}>Checking…</div>;
  if (boats.length === 0) {
    return (
      <div style={{ padding: "4px 16px 12px", display: "flex", alignItems: "center", gap: 10 }}>
        <span style={{ flex: 1, fontSize: 12, color: "var(--x-text-2)" }}>An ArduPilot / PX4 boat over a telemetry radio or the network. RC boat kits show under Robots.</span>
        <button type="button" style={chip} onClick={onAdd}>
          Add a boat
        </button>
      </div>
    );
  }
  return (
    <div style={{ padding: "4px 16px 12px", display: "flex", flexDirection: "column", gap: 10 }}>
      {boats.length > 1 && (
        <button type="button" style={{ ...red, padding: "9px 12px", fontSize: 13 }} onClick={() => void stopAllBoats().then((r) => setMessage(r.join(" ")))}>
          ■ Stop all boats
        </button>
      )}
      {message && <div style={{ fontSize: 12, color: "var(--x-success)" }}>{message}</div>}
      {boats.map((b) => (
        <BoatRow key={b.id} boat={b} onChanged={onChanged} />
      ))}
    </div>
  );
}
