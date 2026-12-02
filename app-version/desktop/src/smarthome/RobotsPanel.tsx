/**
 * Robots in the Smart Home app: run and stop actions, teach a servo robot poses by hand,
 * and (advanced) edit a robot's actions as JSON — ROS topics/services with parameters,
 * pose positions, timings. New robots come from "Connect a device".
 */
import { useEffect, useState } from "react";
import { type Robot, actionLabel, deleteRobot, listRobots, runRobotAction, saveRobot, stopAllRobots, stopRobot } from "../lib/robotsApi";
import DrivePad from "../workspace/DrivePad";
import RobotTeach from "../workspace/RobotTeach";

const panel = { padding: 10, borderRadius: 8, background: "var(--x-l1)", border: "1px solid var(--x-border-strong)" } as const;
const stopStyle = { background: "#c5221f", color: "#fff", border: "none", borderRadius: 6, padding: "4px 10px", fontWeight: 600 } as const;

export default function RobotsPanel() {
  const [robots, setRobots] = useState<Robot[]>([]);
  const [open, setOpen] = useState<{ id: string; view: "teach" | "json" } | null>(null);
  const [json, setJson] = useState("");
  const [message, setMessage] = useState<{ text: string; error?: boolean } | null>(null);

  const fail = (err: unknown) => setMessage({ text: err instanceof Error ? err.message : String(err), error: true });
  const refresh = () => {
    listRobots()
      .then((r) => setRobots(Array.isArray(r) ? r : []))
      .catch(fail);
  };
  useEffect(refresh, []);
  // While something moves, keep its status fresh.
  useEffect(() => {
    if (!robots.some((r) => r.running)) return;
    const t = setTimeout(refresh, 1000);
    return () => clearTimeout(t);
  }, [robots]);

  const say = (p: Promise<string>) =>
    p
      .then((text) => setMessage({ text }))
      .catch(fail)
      .finally(refresh);
  const replace = (r: Robot) => setRobots((all) => all.map((x) => (x.id === r.id ? r : x)));

  return (
    <div style={{ ...panel, display: "flex", flexDirection: "column", gap: 8 }}>
      <div style={{ display: "flex", alignItems: "center", gap: 8 }}>
        <strong style={{ fontSize: 13, flex: 1 }}>Robots</strong>
        {robots.length > 0 && (
          <button style={stopStyle} onClick={() => say(stopAllRobots().then((r) => r.join(" ")))}>
            ■ Stop all
          </button>
        )}
      </div>
      {robots.length === 0 && (
        <div style={{ fontSize: 12, color: "var(--x-text-2)" }}>
          No robots yet. Add one with “+ Connect a device” → A robot, in the Actuators menu.
        </div>
      )}
      {robots.map((r) => (
        <div key={r.id} style={{ borderTop: "1px solid var(--x-border)", paddingTop: 6, display: "flex", flexDirection: "column", gap: 6 }}>
          <div style={{ display: "flex", alignItems: "center", gap: 8, flexWrap: "wrap" }}>
            <div style={{ minWidth: 160, flex: 1 }}>
              <div style={{ fontSize: 13, fontWeight: 600 }}>
                {r.name} {r.running && <span style={{ fontSize: 11, color: "var(--x-info)" }}>· doing “{actionLabel(r.running)}”…</span>}
              </div>
              <div style={{ fontSize: 11, color: "var(--x-muted)", fontFamily: "monospace" }}>
                {r.kind === "ros2"
                  ? `${r.url} · max ${r.max_speed} m/s`
                  : r.kind === "car"
                    ? `car kit · ${r.link === "http" ? r.url : r.port} · ${r.drive_s} s per move`
                    : `${r.port} · ${r.protocol} · servos ${r.servos.join(",")}`}
              </div>
              {r.last && !r.running && <div style={{ fontSize: 11, color: r.last.ok ? "var(--x-success)" : "var(--x-danger)" }}>{r.last.result}</div>}
            </div>
            {Object.keys(r.actions).map((a) => (
              <button key={a} disabled={!!r.running} onClick={() => say(runRobotAction(r.id, a))}>
                {actionLabel(a)}
              </button>
            ))}
            <button style={stopStyle} onClick={() => say(stopRobot(r.id))}>
              ■ Stop
            </button>
            {r.kind === "servo" && (
              <button onClick={() => setOpen(open?.id === r.id && open.view === "teach" ? null : { id: r.id, view: "teach" })}>Teach poses</button>
            )}
            <button
              onClick={() => {
                setJson(
                  JSON.stringify(
                    r.kind === "car"
                      ? { commands: r.commands, drive_s: r.drive_s, newline: r.newline, ...(r.link === "http" ? { url: r.url } : { port: r.port, baud_rate: r.baud_rate }) }
                      : { actions: r.actions, ...(r.kind === "ros2" ? { stop_action: r.stop_action, max_speed: r.max_speed, max_turn: r.max_turn } : { limits: r.limits }) },
                    null,
                    2,
                  ),
                );
                setOpen(open?.id === r.id && open.view === "json" ? null : { id: r.id, view: "json" });
              }}
            >
              Advanced
            </button>
            <button onClick={() => void deleteRobot(r.id).then(refresh).catch(fail)} style={{ color: "var(--x-danger)" }}>
              Delete
            </button>
          </div>
          <DrivePad robot={r} onMove={(a) => say(runRobotAction(r.id, a))} onStop={() => say(stopRobot(r.id))} />
          {open?.id === r.id && open.view === "teach" && <RobotTeach robot={r} onChange={replace} />}
          {open?.id === r.id && open.view === "json" && (
            <div style={{ display: "flex", flexDirection: "column", gap: 6 }}>
              <div style={{ fontSize: 11, color: "var(--x-text-2)", lineHeight: 1.5 }}>
                ROS: {"{"}"type":"publish","topic":"/cmd_vel","msg_type":"geometry_msgs/msg/Twist","msg":{"{"}…{"}"},"duration_s":2{"}"} or {"{"}"type":"service","service":"/stand_up","srv_type":"std_srvs/srv/Trigger","args":{"{}"}{"}"}.
                Servos: {"{"}"type":"pose","positions":{"{"}"1":500{"}"},"time_ms":800{"}"} or {"{"}"type":"sequence","steps":["a","b"],"time_ms":800,"repeat":2{"}"}.
                Limits per servo: {"{"}"2":[100,900]{"}"}. Car kits: commands (forward/backward/left/right/stop + extras), drive_s (max 5),
                newline. Speeds are capped at 1 m/s, walks at 10 s and car moves at 5 s whatever is set here.
              </div>
              <textarea style={{ fontFamily: "monospace", fontSize: 12, minHeight: 180 }} value={json} onChange={(e) => setJson(e.target.value)} />
              <div style={{ display: "flex", gap: 8 }}>
                <button
                  onClick={() => {
                    let extra: Record<string, unknown>;
                    try {
                      extra = JSON.parse(json);
                    } catch {
                      return setMessage({ text: "That isn't valid JSON.", error: true });
                    }
                    void saveRobot({ ...r, ...extra })
                      .then((saved) => {
                        replace(saved);
                        setOpen(null);
                        setMessage({ text: `Saved ${saved.name}.` });
                      })
                      .catch(fail);
                  }}
                >
                  Save
                </button>
                <button onClick={() => setOpen(null)}>Cancel</button>
              </div>
            </div>
          )}
        </div>
      ))}
      {message && <div style={{ fontSize: 12, color: message.error ? "var(--x-danger)" : "var(--x-success)" }}>{message.text}</div>}
    </div>
  );
}
