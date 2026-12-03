/** Robots (agent-core /robots, per XMANDE user): ROS 2 over Wi-Fi, or bus servos on a serial port. */
import { AGENT_BASE, agentFetch, parseJsonOrThrow } from "./api";

export type RobotKind = "ros2" | "servo" | "car";
export type ServoProtocol = "lx16a" | "feetech" | "dynamixel" | "text";

export type RobotAction =
  | { type: "publish"; topic: string; msg_type: string; msg: Record<string, unknown>; duration_s?: number; rate_hz?: number }
  | { type: "service"; service: string; srv_type?: string; args?: Record<string, unknown> }
  | { type: "pose"; positions: Record<string, number>; time_ms: number }
  | { type: "sequence"; steps: string[]; time_ms: number; repeat?: number }
  | { type: "drive"; command: string; duration_s: number }
  | { type: "send"; command: string };

export interface Robot {
  id: string;
  name: string;
  kind: RobotKind;
  url: string;
  port: string;
  baud_rate: number;
  protocol: ServoProtocol;
  servos: number[];
  limits: Record<string, [number, number]>;
  actions: Record<string, RobotAction>;
  stop_action: RobotAction | null;
  max_speed: number;
  max_turn: number;
  /** Car kits: "serial" (USB/Bluetooth COM port) or "http" (the ESP32's web page). */
  link: "serial" | "http" | "";
  commands: Record<string, string>;
  newline: boolean;
  drive_s: number;
  /** For the UI: "car" or "boat" (car kits), else "". */
  body: "" | "car" | "boat";
  /** The action it's doing right now, if any. */
  running: string | null;
  last: { action: string; ok: boolean; result: string; at: number } | null;
}

export type RobotInput = Partial<Omit<Robot, "running" | "last">> & { name: string; kind: RobotKind };

export interface RosProbe {
  url: string;
  topics: { name: string; type: string }[];
  services: { name: string; type: string }[];
}

const post = async <T>(path: string, body?: unknown): Promise<T> =>
  parseJsonOrThrow<T>(
    await agentFetch(`${AGENT_BASE}${path}`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: body === undefined ? undefined : JSON.stringify(body),
    }),
  );

export async function listRobots(): Promise<Robot[]> {
  return parseJsonOrThrow<Robot[]>(await agentFetch(`${AGENT_BASE}/robots`));
}

export const saveRobot = (robot: RobotInput) => post<Robot>("/robots", robot);

export async function deleteRobot(id: string): Promise<void> {
  await parseJsonOrThrow(await agentFetch(`${AGENT_BASE}/robots/${encodeURIComponent(id)}`, { method: "DELETE" }));
}

/** The user's own click: starts the action and returns at once. */
export const runRobotAction = async (id: string, action: string) =>
  (await post<{ result: string }>(`/robots/${encodeURIComponent(id)}/action`, { action })).result;

export const stopRobot = async (id: string) => (await post<{ result: string }>(`/robots/${encodeURIComponent(id)}/stop`)).result;

/** The emergency stop: every robot. */
export const stopAllRobots = async () => (await post<{ results: string[] }>("/robots/stop-all")).results;

export const probeRos = (url: string) => post<RosProbe>("/robots/ros/probe", { url });

export const scanServos = (port: string, protocol: ServoProtocol, baud_rate?: number) =>
  post<{ port: string; baud_rate: number; protocol: ServoProtocol; servos: { id: number; position: number }[] }>("/robots/servo/scan", {
    port,
    protocol,
    baud_rate,
  });

/** on=false: relax (the robot goes limp, so it can be posed by hand). */
export const setRobotTorque = async (id: string, on: boolean) =>
  (await post<{ result: string }>(`/robots/${encodeURIComponent(id)}/torque`, { on })).result;

export const recordRobotPose = (id: string, name: string, time_ms = 1000) => post<Robot>(`/robots/${encodeURIComponent(id)}/pose`, { name, time_ms });

export const SERVO_TYPES: { id: ServoProtocol; title: string; detail: string }[] = [
  { id: "lx16a", title: "Hiwonder / LewanSoul bus servos", detail: "LX-16A, LX-224, HTD-45H (TonyPi, Ainex…)" },
  { id: "feetech", title: "Feetech servos", detail: "STS3215 and other STS/SMS" },
  { id: "dynamixel", title: "Robotis Dynamixel", detail: "X series (XL330, XL430, XM430…)" },
  { id: "text", title: "My own board", detail: "An ESP32 or Arduino that reads text commands" },
];

/** "walk_forward" -> "walk forward". */
export const actionLabel = (name: string) => name.replace(/[_-]+/g, " ");

/** Movement presets for a ROS walking topic (Twist), at the robot's speed limit. */
export function walkActions(topic: string, msgType: string, speed: number, turn: number): Record<string, RobotAction> {
  const twist = (x: number, z: number) => ({
    type: "publish" as const,
    topic,
    msg_type: msgType,
    msg: { linear: { x, y: 0, z: 0 }, angular: { x: 0, y: 0, z } },
    duration_s: 2,
    rate_hz: 10,
  });
  return {
    walk_forward: twist(speed, 0),
    walk_backward: twist(-speed, 0),
    turn_left: twist(0, turn),
    turn_right: twist(0, -turn),
  };
}

/** The four directions of a driving pad, for a car kit or a ROS robot that can walk. */
export function driveActions(robot: Robot): { up: string; down: string; left: string; right: string } | null {
  const has = (...names: string[]) => names.every((n) => n in robot.actions);
  if (has("forward", "backward", "left", "right")) return { up: "forward", down: "backward", left: "left", right: "right" };
  if (has("walk_forward", "walk_backward", "turn_left", "turn_right")) return { up: "walk_forward", down: "walk_backward", left: "turn_left", right: "turn_right" };
  return null;
}
