/**
 * Drones in the Actuators popup: status, Take off (after a short pre-flight checklist),
 * Land and Hover (always one click), a flight pad once it's up, and — tucked away behind a
 * warning — the emergency motor stop.
 */
import { type CSSProperties, useEffect, useState } from "react";
import { type Drone, type FlyAction, deleteDrone, droneStatus, emergencyStopDrone, flyDrone, landAllDrones } from "../lib/dronesApi";

const chip: CSSProperties = { background: "var(--x-l4)", border: "none", color: "var(--x-text)", borderRadius: 8, padding: "6px 10px", fontSize: 12, cursor: "pointer" };
const land: CSSProperties = { ...chip, background: "#e37400", color: "#fff", fontWeight: 600 };
const key: CSSProperties = { ...chip, width: 40, height: 32, padding: 0, fontSize: 14 };

const CHECKS = ["Open space, no people underneath", "I can see the drone the whole time", "Flying is allowed here"];

function DroneRow({ drone, onChanged }: { drone: Drone; onChanged: () => void }) {
  const [status, setStatus] = useState<string | null>(null);
  const [checklist, setChecklist] = useState<boolean[] | null>(null);
  const [flying, setFlying] = useState(false);
  const [confirm, setConfirm] = useState<"emergency" | "remove" | null>(null);
  const [message, setMessage] = useState<{ text: string; error?: boolean } | null>(null);
  const [busy, setBusy] = useState(false);

  const load = () =>
    droneStatus(drone.id)
      .then((s) => {
        setStatus(s.text.replace(`${drone.name} — `, ""));
        if (s.armed || (s.altitude_m ?? 0) > 0.3) setFlying(true); // already in the air: show the pad
      })
      .catch((err) => setStatus(err instanceof Error ? err.message : String(err)));
  useEffect(() => {
    void load();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [drone.id]);

  const run = (p: Promise<string>, after?: () => void) => {
    setBusy(true);
    p.then((text) => {
      setMessage({ text });
      after?.();
    })
      .catch((err) => setMessage({ text: err instanceof Error ? err.message : String(err), error: true }))
      .finally(() => setBusy(false));
  };
  const fly = (action: FlyAction, amount?: number) => run(flyDrone(drone.id, action, amount));
  const step = Math.min(1, drone.max_move_m);

  return (
    <div style={{ display: "flex", flexDirection: "column", gap: 6 }}>
      <div style={{ display: "flex", alignItems: "baseline", gap: 6 }}>
        <span style={{ fontSize: 12, fontWeight: 600 }}>🛸 {drone.name}</span>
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
          🛫 Take off
        </button>
        <button type="button" style={land} onClick={() => run(flyDrone(drone.id, "land"), () => setFlying(false))}>
          🛬 Land
        </button>
        <button type="button" style={chip} onClick={() => fly("hover")}>
          ⏸ Hover
        </button>
        {drone.kind === "mavlink" && (
          <button type="button" style={chip} disabled={busy} onClick={() => fly("return_home")}>
            🏠 Return home
          </button>
        )}
        <button type="button" style={{ ...chip, color: "var(--x-danger)" }} title="Emergency motor stop" onClick={() => setConfirm("emergency")}>
          ⚠
        </button>
      </div>

      {checklist && (
        <div style={{ display: "flex", flexDirection: "column", gap: 4, fontSize: 12, background: "var(--x-l4)", borderRadius: 8, padding: "8px 10px" }}>
          <span>Before take off:</span>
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
                run(flyDrone(drone.id, "takeoff"), () => {
                  setFlying(true);
                  void load();
                });
              }}
            >
              Take off
            </button>
            <button type="button" style={chip} onClick={() => setChecklist(null)}>
              Cancel
            </button>
          </span>
        </div>
      )}

      {flying && (
        <div style={{ display: "flex", gap: 14, alignItems: "center" }}>
          <div style={{ display: "grid", gridTemplateColumns: "repeat(3, 40px)", gap: 4 }} aria-label={`Fly ${drone.name}`}>
            <button type="button" style={key} title="Turn left 45°" disabled={busy} onClick={() => fly("turn_left", 45)}>
              ⟲
            </button>
            <button type="button" style={key} title={`Forward ${step} m`} disabled={busy} onClick={() => fly("forward", step)}>
              ▲
            </button>
            <button type="button" style={key} title="Turn right 45°" disabled={busy} onClick={() => fly("turn_right", 45)}>
              ⟳
            </button>
            <button type="button" style={key} title={`Left ${step} m`} disabled={busy} onClick={() => fly("left", step)}>
              ◀
            </button>
            <button type="button" style={{ ...key, background: "#e37400", color: "#fff" }} title="Hover" onClick={() => fly("hover")}>
              ⏸
            </button>
            <button type="button" style={key} title={`Right ${step} m`} disabled={busy} onClick={() => fly("right", step)}>
              ▶
            </button>
            <span />
            <button type="button" style={key} title={`Back ${step} m`} disabled={busy} onClick={() => fly("back", step)}>
              ▼
            </button>
            <span />
          </div>
          <div style={{ display: "flex", flexDirection: "column", gap: 4 }}>
            <button type="button" style={key} title={`Up ${step} m`} disabled={busy} onClick={() => fly("up", step)}>
              ⤒
            </button>
            <button type="button" style={key} title={`Down ${step} m`} disabled={busy} onClick={() => fly("down", step)}>
              ⤓
            </button>
          </div>
          <span style={{ fontSize: 11, color: "var(--x-text-2)", lineHeight: 1.5 }}>
            {step} m per press
            <br />
            max {drone.max_alt_m} m high
          </span>
        </div>
      )}

      {confirm && (
        <div style={{ display: "flex", alignItems: "center", gap: 8, fontSize: 12, background: confirm === "emergency" ? "var(--x-tint-danger)" : "var(--x-l4)", borderRadius: 8, padding: "8px 10px" }}>
          <span style={{ flex: 1 }}>
            {confirm === "emergency"
              ? "Motors stop at once and the drone FALLS. Only if it's about to hit someone — otherwise use Land."
              : `Remove ${drone.name} from XMANDE?`}
          </span>
          <button
            type="button"
            style={{ ...chip, background: confirm === "emergency" ? "#c5221f" : "#8ab4f8", color: confirm === "emergency" ? "#fff" : "#202124" }}
            onClick={() => {
              const what = confirm;
              setConfirm(null);
              if (what === "emergency") run(emergencyStopDrone(drone.id), () => setFlying(false));
              else void deleteDrone(drone.id).then(onChanged).catch((err) => setMessage({ text: String(err), error: true }));
            }}
          >
            {confirm === "emergency" ? "Stop motors" : "Remove"}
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

export default function DronesSection({ drones, onAdd, onChanged }: { drones: Drone[] | null; onAdd: () => void; onChanged: () => void }) {
  const [message, setMessage] = useState<string | null>(null);
  if (drones === null) return <div style={{ padding: "6px 16px 12px", fontSize: 12, color: "var(--x-text-2)" }}>Checking…</div>;
  if (drones.length === 0) {
    return (
      <div style={{ padding: "4px 16px 12px", display: "flex", alignItems: "center", gap: 10 }}>
        <span style={{ flex: 1, fontSize: 12, color: "var(--x-text-2)" }}>A Tello over its Wi-Fi, or an ArduPilot/PX4 drone over a telemetry radio or the network.</span>
        <button type="button" style={chip} onClick={onAdd}>
          Add a drone
        </button>
      </div>
    );
  }
  return (
    <div style={{ padding: "4px 16px 12px", display: "flex", flexDirection: "column", gap: 10 }}>
      {drones.length > 1 && (
        <button type="button" style={{ ...land, padding: "9px 12px", fontSize: 13 }} onClick={() => void landAllDrones().then((r) => setMessage(r.join(" ")))}>
          🛬 Land all drones
        </button>
      )}
      {message && <div style={{ fontSize: 12, color: "var(--x-success)" }}>{message}</div>}
      {drones.map((d) => (
        <DroneRow key={d.id} drone={d} onChanged={onChanged} />
      ))}
    </div>
  );
}
