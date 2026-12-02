/**
 * Arrow buttons for anything that drives or walks: each press is one short timed move
 * (it stops by itself), and the middle button stops at once.
 */
import type { CSSProperties } from "react";
import type { Robot } from "../lib/robotsApi";
import { driveActions } from "../lib/robotsApi";

const key: CSSProperties = {
  width: 40,
  height: 34,
  background: "var(--x-l4)",
  border: "none",
  color: "var(--x-text)",
  borderRadius: 8,
  fontSize: 16,
  cursor: "pointer",
};

export default function DrivePad({ robot, onMove, onStop }: { robot: Robot; onMove: (action: string) => void; onStop: () => void }) {
  const dirs = driveActions(robot);
  if (!dirs) return null;
  const cell = (label: string, action: string) => (
    <button type="button" style={key} title={action.replace(/_/g, " ")} onClick={() => onMove(action)}>
      {label}
    </button>
  );
  return (
    <div style={{ display: "grid", gridTemplateColumns: "repeat(3, 40px)", gap: 4, justifyContent: "start" }} aria-label={`Drive ${robot.name}`}>
      <span />
      {cell("▲", dirs.up)}
      <span />
      {cell("◀", dirs.left)}
      <button type="button" style={{ ...key, background: "#c5221f", color: "#fff", fontSize: 13 }} title="Stop" onClick={onStop}>
        ■
      </button>
      {cell("▶", dirs.right)}
      <span />
      {cell("▼", dirs.down)}
      <span />
    </div>
  );
}
