/**
 * Teach a servo robot by hand: relax it (it goes limp), pose it, record the pose under a
 * name, and string poses into a motion (e.g. wave = arm up, arm down, arm up). No servo
 * numbers or positions to type.
 */
import { type CSSProperties, useState } from "react";
import { type Robot, actionLabel, recordRobotPose, runRobotAction, saveRobot, setRobotTorque, stopRobot } from "../lib/robotsApi";

const btn: CSSProperties = { background: "var(--x-l4)", border: "none", color: "var(--x-text)", borderRadius: 8, padding: "6px 12px", fontSize: 12, cursor: "pointer" };
const field: CSSProperties = {
  boxSizing: "border-box",
  background: "var(--x-l4)",
  color: "var(--x-text)",
  border: "1px solid var(--x-border-strong)",
  borderRadius: 8,
  padding: "6px 10px",
  fontSize: 13,
};
const hint: CSSProperties = { fontSize: 12, color: "var(--x-text-2)", lineHeight: 1.5 };

export default function RobotTeach({ robot, onChange }: { robot: Robot; onChange: (r: Robot) => void }) {
  const [relaxed, setRelaxed] = useState(false);
  const [poseName, setPoseName] = useState("");
  const [motion, setMotion] = useState<string[]>([]);
  const [motionName, setMotionName] = useState("");
  const [message, setMessage] = useState<{ text: string; error?: boolean } | null>(null);
  const [busy, setBusy] = useState(false);

  const poses = Object.entries(robot.actions).filter(([, a]) => a.type === "pose").map(([n]) => n);
  const motions = Object.entries(robot.actions).filter(([, a]) => a.type === "sequence").map(([n]) => n);

  async function act(fn: () => Promise<string | void>) {
    setBusy(true);
    setMessage(null);
    try {
      const text = await fn();
      if (text) setMessage({ text });
    } catch (err) {
      setMessage({ text: err instanceof Error ? err.message : String(err), error: true });
    } finally {
      setBusy(false);
    }
  }

  return (
    <div style={{ display: "flex", flexDirection: "column", gap: 10, fontSize: 13 }}>
      <ol style={{ ...hint, margin: 0, paddingLeft: 18 }}>
        <li>Hold the robot (or lay it down) — when relaxed it can't stand by itself.</li>
        <li>
          Click <b>Relax</b>, then move its arms and legs by hand into a pose.
        </li>
        <li>
          Give the pose a name and click <b>Record pose</b>. Click <b>Hold</b> when you're done.
        </li>
      </ol>
      <div style={{ display: "flex", gap: 8, flexWrap: "wrap", alignItems: "center" }}>
        <button
          type="button"
          style={{ ...btn, background: relaxed ? "#5f6368" : "var(--x-l4)" }}
          disabled={busy}
          onClick={() => void act(async () => { const t = await setRobotTorque(robot.id, false); setRelaxed(true); return t; })}
        >
          Relax
        </button>
        <button
          type="button"
          style={btn}
          disabled={busy}
          onClick={() => void act(async () => { const t = await setRobotTorque(robot.id, true); setRelaxed(false); return t; })}
        >
          Hold
        </button>
        <input style={{ ...field, flex: 1, minWidth: 120 }} placeholder="Pose name, e.g. stand" value={poseName} onChange={(e) => setPoseName(e.target.value)} />
        <button
          type="button"
          style={{ ...btn, background: "#8ab4f8", color: "#202124", fontWeight: 600 }}
          disabled={busy || !poseName.trim()}
          onClick={() =>
            void act(async () => {
              const saved = await recordRobotPose(robot.id, poseName.trim());
              onChange(saved);
              setPoseName("");
              return `Recorded “${poseName.trim()}”.`;
            })
          }
        >
          Record pose
        </button>
      </div>

      {poses.length > 0 && (
        <div style={{ display: "flex", flexDirection: "column", gap: 6 }}>
          <span>Poses — click one to try it (the robot holds and moves there):</span>
          <div style={{ display: "flex", gap: 6, flexWrap: "wrap" }}>
            {poses.map((p) => (
              <span key={p} style={{ display: "inline-flex", gap: 2 }}>
                <button type="button" style={btn} disabled={busy} onClick={() => void act(() => runRobotAction(robot.id, p))}>
                  {actionLabel(p)}
                </button>
                <button type="button" style={{ ...btn, padding: "6px 8px" }} title="Add to the motion below" onClick={() => setMotion([...motion, p])}>
                  ＋
                </button>
              </span>
            ))}
            <button type="button" style={{ ...btn, background: "#c5221f" }} onClick={() => void act(() => stopRobot(robot.id))}>
              ■ Stop
            </button>
          </div>
        </div>
      )}

      {poses.length > 1 && (
        <div style={{ display: "flex", flexDirection: "column", gap: 6 }}>
          <span>
            Make a motion from poses <span style={hint}>(click ＋ on the poses, in order)</span>
          </span>
          <div style={{ ...hint, minHeight: 18 }}>{motion.length ? motion.map(actionLabel).join(" → ") : "No poses picked yet."}</div>
          <div style={{ display: "flex", gap: 8 }}>
            <input style={{ ...field, flex: 1 }} placeholder="Motion name, e.g. wave" value={motionName} onChange={(e) => setMotionName(e.target.value)} />
            <button type="button" style={btn} onClick={() => setMotion([])} disabled={!motion.length}>
              Clear
            </button>
            <button
              type="button"
              style={btn}
              disabled={busy || motion.length < 2 || !motionName.trim()}
              onClick={() =>
                void act(async () => {
                  const saved = await saveRobot({
                    ...robot,
                    actions: { ...robot.actions, [motionName.trim()]: { type: "sequence", steps: motion, time_ms: 800 } },
                  });
                  onChange(saved);
                  setMotion([]);
                  setMotionName("");
                  return `Saved the motion “${motionName.trim()}”.`;
                })
              }
            >
              Save motion
            </button>
          </div>
        </div>
      )}
      {motions.length > 0 && <div style={hint}>Motions: {motions.map(actionLabel).join(", ")}</div>}
      {message && <div style={{ fontSize: 12, color: message.error ? "var(--x-danger)" : "var(--x-success)" }}>{message.text}</div>}
    </div>
  );
}
