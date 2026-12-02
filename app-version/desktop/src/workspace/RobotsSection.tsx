/**
 * Robots and robot cars in the Actuators popup: a big red "Stop all robots" button, and per
 * robot its actions (each asks "is there room around it?" before moving), a driving pad for
 * anything that drives or walks (asks once, then each arrow is one short move) and Stop.
 */
import { type CSSProperties, useEffect, useState } from "react";
import { type Robot, actionLabel, driveActions, runRobotAction, stopAllRobots, stopRobot } from "../lib/robotsApi";
import DrivePad from "./DrivePad";

const chip: CSSProperties = { background: "var(--x-l4)", border: "none", color: "var(--x-text)", borderRadius: 8, padding: "6px 10px", fontSize: 12, cursor: "pointer" };
const red: CSSProperties = { ...chip, background: "#c5221f", color: "#fff", fontWeight: 600 };

/** "forward" on a car reads "drive forward" ("go forward" on a boat); "left" reads "turn left". */
function verb(robot: Robot, action: string): string {
  if (robot.kind === "car" && (action === "forward" || action === "backward")) return `${robot.body === "boat" ? "go" : "drive"} ${action}`;
  if (robot.kind === "car" && (action === "left" || action === "right")) return `turn ${action}`;
  return actionLabel(action);
}

export default function RobotsSection({ robots, onAdd, onChanged }: { robots: Robot[] | null; onAdd: () => void; onChanged: () => void }) {
  const [confirming, setConfirming] = useState<{ robot: Robot; action: string } | null>(null);
  const [message, setMessage] = useState<{ text: string; error?: boolean } | null>(null);
  /** Robots whose driving pad the user already confirmed once. */
  const [armed, setArmed] = useState<Set<string>>(new Set());

  // While a robot moves, refresh so its "doing …" line clears when it's done.
  const moving = (robots ?? []).some((r) => r.running);
  useEffect(() => {
    if (!moving) return;
    const t = setTimeout(onChanged, 1000);
    return () => clearTimeout(t);
  }, [moving, robots, onChanged]);

  const say = (p: Promise<string>) =>
    p
      .then((text) => setMessage({ text }))
      .catch((err) => setMessage({ text: err instanceof Error ? err.message : String(err), error: true }))
      .finally(onChanged);

  if (robots === null) return <div style={{ padding: "6px 16px 12px", fontSize: 12, color: "var(--x-text-2)" }}>Checking…</div>;
  if (robots.length === 0) {
    return (
      <div style={{ padding: "4px 16px 12px", display: "flex", alignItems: "center", gap: 10 }}>
        <span style={{ flex: 1, fontSize: 12, color: "var(--x-text-2)" }}>No robots yet. Humanoids, robot cars and other robots — over Wi-Fi, USB or Bluetooth.</span>
        <button type="button" style={chip} onClick={onAdd}>
          Add a robot
        </button>
      </div>
    );
  }
  return (
    <div style={{ padding: "4px 16px 12px", display: "flex", flexDirection: "column", gap: 8 }}>
      <button type="button" style={{ ...red, padding: "9px 12px", fontSize: 13 }} onClick={() => say(stopAllRobots().then((r) => r.join(" ")))}>
        ■ Stop all robots
      </button>
      {robots.map((r) => {
        const pad = driveActions(r);
        const padNames = pad ? Object.values(pad) : [];
        return (
        <div key={r.id} style={{ display: "flex", flexDirection: "column", gap: 6 }}>
        <div style={{ display: "flex", alignItems: "center", gap: 6, flexWrap: "wrap" }}>
          <span style={{ flex: 1, minWidth: 90, fontSize: 12 }} title={r.url || r.port}>
            {r.body === "boat" ? "🚤" : r.kind === "car" ? "🚗" : "🤖"} {r.name}
            {r.running && <span style={{ color: "var(--x-info)" }}> · {actionLabel(r.running)}…</span>}
          </span>
          {Object.keys(r.actions)
            .filter((a) => !padNames.includes(a))
            .slice(0, 5)
            .map((a) => (
              <button key={a} type="button" style={chip} disabled={!!r.running} onClick={() => setConfirming({ robot: r, action: a })}>
                {actionLabel(a)}
              </button>
            ))}
          <button type="button" style={red} onClick={() => say(stopRobot(r.id))}>
            ■ Stop
          </button>
        </div>
        {pad && (
          <DrivePad
            robot={r}
            onMove={(a) => (armed.has(r.id) ? say(runRobotAction(r.id, a)) : setConfirming({ robot: r, action: a }))}
            onStop={() => say(stopRobot(r.id))}
          />
        )}
        </div>
        );
      })}
      {confirming && (
        <div style={{ display: "flex", alignItems: "center", gap: 8, fontSize: 12, background: "var(--x-l4)", borderRadius: 8, padding: "8px 10px" }}>
          <span style={{ flex: 1 }}>
            {confirming.robot.name} will {verb(confirming.robot, confirming.action)}. Is there room around it?
          </span>
          <button
            type="button"
            style={{ ...chip, background: "#8ab4f8", color: "#202124" }}
            onClick={() => {
              const { robot, action } = confirming;
              setConfirming(null);
              if (Object.values(driveActions(robot) ?? {}).includes(action)) setArmed(new Set(armed).add(robot.id));
              say(runRobotAction(robot.id, action));
            }}
          >
            Yes, go
          </button>
          <button type="button" style={chip} onClick={() => setConfirming(null)}>
            No
          </button>
        </div>
      )}
      {message && <div style={{ fontSize: 12, color: message.error ? "var(--x-danger)" : "var(--x-success)" }}>{message.text}</div>}
    </div>
  );
}
