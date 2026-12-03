"""Robots (humanoids and other moving machines), per XMANDE user.

A robot is reached one of two ways:

- ``ros2``: over Wi-Fi through rosbridge (robot_ros.py). Its actions publish to a topic
  (walk: a Twist for a few seconds) or call a service (stand up, sit down);
- ``servo``: bus servos on a USB/Bluetooth serial port (robot_servo.py). Its actions are
  poses (target positions for some servos, reached in a time) and sequences of poses;
- ``car``: a robot car kit (robot_car.py) driven by text commands over a serial port
  (USB, Bluetooth HC-05) or the ESP32's web page on Wi-Fi. Its actions are timed drives
  (forward/backward/left/right, always followed by stop) and extra commands (horn, lights).

Safety, because a humanoid can fall or hit someone:

- every motion the Assistant asks for waits for the user's Allow click (robot_tools.py);
- stopping is never gated: ``stop`` / ``stop_all`` halt at once, for the user or the Assistant;
- one motion at a time per robot; a new one is refused until the current one ends or is stopped;
- walking speed is clamped (max_speed m/s, max_turn rad/s), walks last at most 10 s and
  always end with a zero velocity; car drives last at most 5 s and always end with stop; servo moves never take under 100 ms and stay inside each
  servo's recorded limits;
- stopping servos holds them where they are (torque stays on); going limp ("relax") is a
  separate, explicit user action.
"""

from __future__ import annotations

import asyncio
import json
import re
import threading
import time
from dataclasses import asdict, dataclass, field
from pathlib import Path
from typing import Any, Literal

from . import actuator_log, robot_car, robot_ros, robot_servo
from .named_commands import check_name, find_by_ref, slug
from .paths import data_dir, user_scope
from .serial_devices import check_port

Kind = Literal["ros2", "servo", "car"]
MAX_ACTIONS = 60
MAX_SEQUENCE_STEPS = 40
HARD_MAX_SPEED = 1.0  # m/s, whatever the user sets
HARD_MAX_TURN = 2.0  # rad/s
_TOPIC = re.compile(r"^/[A-Za-z0-9_/~]{1,200}$")
_TYPE = re.compile(r"^[A-Za-z0-9_]+/(msg/|srv/)?[A-Za-z0-9_]+$")

_lock = threading.Lock()


class RobotBusy(RuntimeError):
    """The robot is already doing something."""


@dataclass
class Robot:
    id: str
    name: str
    kind: Kind
    url: str = ""  # ros2
    port: str = ""  # servo
    baud_rate: int = 115200
    protocol: str = "lx16a"
    servos: list[int] = field(default_factory=list)
    limits: dict[str, list[int]] = field(default_factory=dict)  # servo id -> [min, max]
    actions: dict[str, dict[str, Any]] = field(default_factory=dict)
    stop_action: dict[str, Any] | None = None  # ros2: run after zeroing velocity
    max_speed: float = 0.3
    max_turn: float = 0.8
    link: str = ""  # car: "serial" or "http"
    commands: dict[str, str] = field(default_factory=dict)  # car: forward=F, …, stop=S
    newline: bool = False  # car: end each command with "\n"
    drive_s: float = 1.0  # car: how long one drive lasts
    body: str = ""  # what it looks like, for the UI: "", "car" or "boat"


# --- Store ---

def _file(user_id: int | None) -> Path:
    return data_dir() / f"robots_{user_scope(user_id)}.json"


def _load(user_id: int | None) -> list[Robot]:
    path = _file(user_id)
    try:
        raw = json.loads(path.read_text(encoding="utf-8")) if path.is_file() else []
        return [Robot(**item) for item in raw]
    except (ValueError, TypeError):
        return []


def _save(user_id: int | None, robots: list[Robot]) -> None:
    path = _file(user_id)
    tmp = path.with_suffix(".tmp")
    tmp.write_text(json.dumps([asdict(r) for r in robots], ensure_ascii=False, indent=1), encoding="utf-8")
    tmp.replace(path)


def list_robots(user_id: int | None) -> list[Robot]:
    with _lock:
        return sorted(_load(user_id), key=lambda r: r.name.lower())


def find(user_id: int | None, ref: str) -> Robot | None:
    return find_by_ref(list_robots(user_id), ref)


def delete(user_id: int | None, robot_id: str) -> bool:
    with _lock:
        robots = _load(user_id)
        remaining = [r for r in robots if r.id != robot_id]
        if len(remaining) == len(robots):
            return False
        _save(user_id, remaining)
        return True


# --- Validation ---

def _clean_servo_ids(ids: Any) -> list[int]:
    out = sorted({int(i) for i in (ids or [])})
    if any(not 0 <= i <= 253 for i in out):
        raise ValueError("Servo IDs go from 0 to 253.")
    return out


def _clean_limits(limits: Any, protocol: str) -> dict[str, list[int]]:
    lo, hi = robot_servo.RANGE[protocol]
    out: dict[str, list[int]] = {}
    for sid, pair in (limits or {}).items():
        a, b = (int(pair[0]), int(pair[1]))
        if not lo <= a < b <= hi:
            raise ValueError(f"Limits for servo {sid} must be within {lo}-{hi}, min below max.")
        out[str(int(sid))] = [a, b]
    return out


def _clean_ros_action(name: str, a: dict[str, Any]) -> dict[str, Any]:
    kind = a.get("type")
    if kind == "publish":
        topic, msg_type = str(a.get("topic", "")).strip(), str(a.get("msg_type", "")).strip()
        if not _TOPIC.match(topic):
            raise ValueError(f"'{name}': '{topic}' isn't a ROS topic name (e.g. /cmd_vel).")
        if not _TYPE.match(msg_type):
            raise ValueError(f"'{name}': '{msg_type}' isn't a message type (e.g. geometry_msgs/msg/Twist).")
        msg = a.get("msg") or {}
        if not isinstance(msg, dict):
            raise ValueError(f"'{name}': the message must be a JSON object.")
        duration = float(a.get("duration_s") or 0)
        if not 0 <= duration <= robot_ros.MAX_PUBLISH_S:
            raise ValueError(f"'{name}': duration must be 0-{robot_ros.MAX_PUBLISH_S:g} s.")
        rate = float(a.get("rate_hz") or 10)
        if not 1 <= rate <= robot_ros.MAX_RATE_HZ:
            raise ValueError(f"'{name}': rate must be 1-{robot_ros.MAX_RATE_HZ:g} Hz.")
        return {"type": "publish", "topic": topic, "msg_type": msg_type, "msg": msg, "duration_s": duration, "rate_hz": rate}
    if kind == "service":
        service, srv_type = str(a.get("service", "")).strip(), str(a.get("srv_type") or "").strip()
        if not _TOPIC.match(service):
            raise ValueError(f"'{name}': '{service}' isn't a ROS service name (e.g. /stand_up).")
        if srv_type and not _TYPE.match(srv_type):
            raise ValueError(f"'{name}': '{srv_type}' isn't a service type (e.g. std_srvs/srv/Trigger).")
        args = a.get("args") or {}
        if not isinstance(args, dict):
            raise ValueError(f"'{name}': the arguments must be a JSON object.")
        return {"type": "service", "service": service, "srv_type": srv_type, "args": args}
    raise ValueError(f"'{name}': a ROS action is a 'publish' or a 'service'.")


def _check_positions(name: str, positions: dict[Any, Any], robot: Robot) -> dict[str, int]:
    lo, hi = robot_servo.RANGE[robot.protocol]
    out: dict[str, int] = {}
    for sid, pos in positions.items():
        sid_i, pos_i = int(sid), int(pos)
        if robot.servos and sid_i not in robot.servos:
            raise ValueError(f"'{name}': servo {sid_i} isn't one of this robot's servos ({', '.join(map(str, robot.servos))}).")
        a, b = robot.limits.get(str(sid_i), [lo, hi])
        if not a <= pos_i <= b:
            raise ValueError(f"'{name}': servo {sid_i} position {pos_i} is outside its limits {a}-{b}.")
        out[str(sid_i)] = pos_i
    if not out:
        raise ValueError(f"'{name}': a pose needs at least one servo position.")
    return out


def _clean_servo_action(name: str, a: dict[str, Any], robot: Robot, names: set[str]) -> dict[str, Any]:
    kind = a.get("type")
    time_ms = max(robot_servo.MIN_MOVE_MS, min(robot_servo.MAX_MOVE_MS, int(a.get("time_ms") or 1000)))
    if kind == "pose":
        return {"type": "pose", "positions": _check_positions(name, dict(a.get("positions") or {}), robot), "time_ms": time_ms}
    if kind == "sequence":
        steps = [slug(s) for s in (a.get("steps") or []) if slug(s)]
        if not steps or len(steps) > MAX_SEQUENCE_STEPS:
            raise ValueError(f"'{name}': a sequence needs 1-{MAX_SEQUENCE_STEPS} poses.")
        missing = [s for s in steps if s not in names or s == name]
        if missing:
            raise ValueError(f"'{name}': unknown pose(s): {', '.join(missing)}.")
        repeat = max(1, min(10, int(a.get("repeat") or 1)))
        return {"type": "sequence", "steps": steps, "time_ms": time_ms, "repeat": repeat}
    raise ValueError(f"'{name}': a servo action is a 'pose' or a 'sequence'.")


def _clean_actions(robot: Robot, actions: dict[str, Any]) -> dict[str, dict[str, Any]]:
    if len(actions) > MAX_ACTIONS:
        raise ValueError(f"At most {MAX_ACTIONS} actions per robot.")
    named = {slug(k): v for k, v in actions.items() if slug(k)}
    if robot.kind == "ros2":
        return {k: _clean_ros_action(k, v) for k, v in named.items()}
    if robot.kind == "car":  # generated from the car's commands
        return {
            c: ({"type": "drive", "command": c, "duration_s": robot.drive_s} if c in robot_car.DRIVE_COMMANDS else {"type": "send", "command": c})
            for c in robot.commands
            if c != "stop"
        }
    poses = {k for k, v in named.items() if v.get("type") == "pose"}
    out = {k: _clean_servo_action(k, v, robot, poses) for k, v in named.items() if v.get("type") == "pose"}
    out.update({k: _clean_servo_action(k, v, robot, poses) for k, v in named.items() if v.get("type") != "pose"})
    return out


def upsert(user_id: int | None, data: dict[str, Any], robot_id: str | None = None) -> Robot:
    name = check_name(data.get("name", ""))
    kind = data.get("kind")
    if kind not in ("ros2", "servo", "car"):
        raise ValueError("A robot connects by 'ros2' (rosbridge over Wi-Fi), 'servo' (serial bus servos) or 'car' (a robot car kit).")
    rid = slug(robot_id or data.get("id") or "") or slug(name) or "robot"
    robot = Robot(rid, name, kind)
    robot.body = data.get("body") if data.get("body") in ("car", "boat") else ""
    if kind == "ros2":
        robot.url = robot_ros.normalize_url(data.get("url", ""))
        robot.max_speed = max(0.05, min(HARD_MAX_SPEED, float(data.get("max_speed") or 0.3)))
        robot.max_turn = max(0.1, min(HARD_MAX_TURN, float(data.get("max_turn") or 0.8)))
        stop_action = data.get("stop_action")
        robot.stop_action = _clean_ros_action("stop", stop_action) if stop_action else None
    elif kind == "car":
        robot.link = data.get("link") or "serial"
        if robot.link == "serial":
            robot.port = check_port(data.get("port", ""))
            robot.baud_rate = int(data.get("baud_rate") or 9600)
            if not 1200 <= robot.baud_rate <= 4_000_000:
                raise ValueError(f"Unsupported baud rate {robot.baud_rate}.")
        elif robot.link == "http":
            robot.url = robot_car.check_url(data.get("url", ""))
        else:
            raise ValueError("A car connects by 'serial' (USB/Bluetooth) or 'http' (its Wi-Fi web page).")
        robot.commands = robot_car.clean_commands(data.get("commands"))
        robot.newline = bool(data.get("newline", False))
        robot.drive_s = max(0.2, min(robot_car.MAX_DRIVE_S, float(data.get("drive_s") or 1.0)))
    else:
        protocol = data.get("protocol") or "lx16a"
        if protocol not in robot_servo.PROTOCOLS:
            raise ValueError(f"Unknown servo protocol '{protocol}'.")
        robot.protocol = protocol
        robot.port = check_port(data.get("port", ""))
        robot.baud_rate = int(data.get("baud_rate") or robot_servo.DEFAULT_BAUD[protocol])
        if not 1200 <= robot.baud_rate <= 4_000_000:
            raise ValueError(f"Unsupported baud rate {robot.baud_rate}.")
        robot.servos = _clean_servo_ids(data.get("servos"))
        robot.limits = _clean_limits(data.get("limits"), protocol)
    robot.actions = _clean_actions(robot, dict(data.get("actions") or {}))
    with _lock:
        robots = [r for r in _load(user_id) if r.id != rid] + [robot]
        _save(user_id, robots)
    return robot


# --- Running ---

@dataclass
class _Run:
    action: str
    task: asyncio.Task
    cancel: threading.Event
    started: float


_running: dict[str, _Run] = {}
_last: dict[str, dict[str, Any]] = {}


def _key(user_id: int | None, robot: Robot) -> str:
    return f"{user_scope(user_id)}:{robot.id}"


def running(user_id: int | None, robot: Robot) -> str | None:
    run = _running.get(_key(user_id, robot))
    return run.action if run and not run.task.done() else None


def status(user_id: int | None, robot: Robot) -> dict[str, Any]:
    return {"running": running(user_id, robot), "last": _last.get(_key(user_id, robot))}


def _frames(robot: Robot, action: dict[str, Any]) -> list[tuple[dict[int, int], int]]:
    if action["type"] == "pose":
        return [({int(k): v for k, v in action["positions"].items()}, action["time_ms"])]
    frames: list[tuple[dict[int, int], int]] = []
    for _ in range(action.get("repeat", 1)):
        for step in action["steps"]:
            pose = robot.actions.get(step)
            if not pose or pose.get("type") != "pose":
                raise ValueError(f"The pose '{step}' no longer exists.")
            frames.append(({int(k): v for k, v in pose["positions"].items()}, action["time_ms"]))
    return frames


def _play_servo(robot: Robot, frames: list[tuple[dict[int, int], int]], cancel: threading.Event) -> str:
    ids = robot.servos or sorted({sid for positions, _ in frames for sid in positions})
    with robot_servo.Bus(robot.port, robot.baud_rate, robot.protocol) as bus:
        for positions, time_ms in frames:
            if cancel.is_set():
                break
            bus.move(positions, time_ms)
            end = time.monotonic() + time_ms / 1000
            while time.monotonic() < end and not cancel.is_set():
                time.sleep(0.02)
        if cancel.is_set():
            bus.stop(ids)
            return "stopped"
    return "done"


async def start_action(user_id: int, robot: Robot, action_name: str, source: actuator_log.Source) -> str:
    """Start one of the robot's actions in the background; returns at once."""
    key_ = slug(action_name)
    action = robot.actions.get(key_)
    if action is None:
        raise ValueError(f"'{robot.name}' has no '{action_name}' action. It has: {', '.join(robot.actions) or 'none yet'}.")
    busy = running(user_id, robot)
    if busy:
        raise RobotBusy(f"{robot.name} is still doing '{busy}'. Wait for it to finish, or stop it first.")
    frames = _frames(robot, action) if robot.kind == "servo" else []
    cancel = threading.Event()
    k = _key(user_id, robot)
    value = {"robot": robot.id, "action": key_}

    async def _run() -> None:
        try:
            if robot.kind == "ros2":
                result = await robot_ros.run_action(robot.url, action, max_speed=robot.max_speed, max_turn=robot.max_turn)
            elif robot.kind == "car" and robot.link == "http":
                result = await robot_car.drive_http(robot.url, robot.commands, action["command"], action.get("duration_s", 0))
            elif robot.kind == "car":
                result = await asyncio.to_thread(
                    robot_car.drive_serial, robot.port, robot.baud_rate, robot.commands, robot.newline, action["command"], action.get("duration_s", 0), cancel
                )
            else:
                result = await asyncio.to_thread(_play_servo, robot, frames, cancel)
            ok, text = True, f"{robot.name}: '{key_}' {result}"
        except asyncio.CancelledError:
            ok, text = True, f"{robot.name}: '{key_}' stopped"
        except Exception as exc:  # noqa: BLE001 - reported in the log and status
            ok, text = False, f"{robot.name}: '{key_}' failed — {exc}"
        _last[k] = {"action": key_, "ok": ok, "result": text, "at": time.time()}
        actuator_log.record(user_id, "robot", key_, value, source, ok, text)

    _running[k] = _Run(key_, asyncio.create_task(_run()), cancel, time.time())
    return f"{robot.name} started '{key_}'. It can be stopped at any time."


async def wait_idle(user_id: int | None, robot: Robot, timeout: float = 30.0) -> None:
    run = _running.get(_key(user_id, robot))
    if run and not run.task.done():
        await asyncio.wait_for(asyncio.shield(run.task), timeout)


async def stop(user_id: int, robot: Robot, source: actuator_log.Source) -> str:
    """Halt now. Never gated: stopping is always allowed."""
    run = _running.get(_key(user_id, robot))
    was = run.action if run and not run.task.done() else None
    try:
        if run and not run.task.done():
            run.cancel.set()
            if robot.kind == "ros2" or (robot.kind == "car" and robot.link == "http"):
                run.task.cancel()
            try:
                await asyncio.wait_for(asyncio.shield(run.task), 3)
            except (asyncio.TimeoutError, asyncio.CancelledError):
                pass
        if robot.kind == "ros2":
            twists = sorted({(a["topic"], a["msg_type"]) for a in robot.actions.values() if a.get("type") == "publish" and robot_ros.is_twist(a["msg_type"])})
            await robot_ros.stop(robot.url, twists, robot.stop_action)
        elif robot.kind == "car" and robot.link == "http":
            await robot_car.send_http(robot.url, robot.commands, "stop")
        elif robot.kind == "car":
            if not was:  # a running serial drive sends stop itself
                await asyncio.to_thread(robot_car.send_serial, robot.port, robot.baud_rate, robot.commands, robot.newline, "stop")
        elif not was:  # a running servo motion stops itself; otherwise hold here now
            await asyncio.to_thread(_hold_servo, robot)
    except Exception as exc:  # noqa: BLE001
        text = f"Couldn't reach {robot.name} to stop it: {exc}"
        actuator_log.record(user_id, "robot", "stop", {"robot": robot.id}, source, False, text)
        raise
    text = f"Stopped {robot.name}" + (f" (was doing '{was}')." if was else ".")
    actuator_log.record(user_id, "robot", "stop", {"robot": robot.id}, source, True, text)
    return text


def _hold_servo(robot: Robot) -> None:
    with robot_servo.Bus(robot.port, robot.baud_rate, robot.protocol) as bus:
        bus.stop(robot.servos)


async def stop_all(user_id: int, source: actuator_log.Source) -> list[str]:
    """The emergency stop: every robot of this user, each tried even if another fails."""
    out: list[str] = []
    for robot in list_robots(user_id):
        try:
            out.append(await stop(user_id, robot, source))
        except Exception as exc:  # noqa: BLE001
            out.append(f"{robot.name}: {exc}")
    return out


# --- Servo setup (the user's own clicks only) ---

def _need_idle_servo(user_id: int | None, robot: Robot) -> None:
    if robot.kind != "servo":
        raise ValueError("Only servo robots have this.")
    if running(user_id, robot):
        raise RobotBusy(f"{robot.name} is moving. Stop it first.")


async def set_torque(user_id: int, robot: Robot, on: bool) -> str:
    """Relax (on=False: the robot goes limp, so it can be posed by hand) or hold (on=True)."""
    _need_idle_servo(user_id, robot)

    def _do() -> None:
        with robot_servo.Bus(robot.port, robot.baud_rate, robot.protocol) as bus:
            bus.torque(robot.servos, on)

    await asyncio.to_thread(_do)
    text = f"{robot.name}: servos {'holding' if on else 'relaxed — it can be posed by hand'}."
    actuator_log.record(user_id, "robot", "torque_on" if on else "relax", {"robot": robot.id}, "user", True, text)
    return text


async def record_pose(user_id: int, robot: Robot, name: str, time_ms: int = 1000) -> Robot:
    """Save where the servos are now as a named pose."""
    _need_idle_servo(user_id, robot)
    pose_name = slug(name)
    if not pose_name:
        raise ValueError("Give the pose a name, e.g. stand.")

    def _read() -> dict[int, int]:
        with robot_servo.Bus(robot.port, robot.baud_rate, robot.protocol) as bus:
            return bus.read_positions(robot.servos)

    positions = await asyncio.to_thread(_read)
    if not positions:
        raise robot_servo.ServoError("No servo answered. Check the power and the cable, then try again.")
    missing = [s for s in robot.servos if s not in positions]
    data = asdict(robot)
    data["actions"] = {**robot.actions, pose_name: {"type": "pose", "positions": {str(k): v for k, v in positions.items()}, "time_ms": time_ms}}
    saved = upsert(user_id, data, robot.id)
    actuator_log.record(
        user_id, "robot", "record_pose", {"robot": robot.id, "pose": pose_name}, "user", True,
        f"{robot.name}: recorded pose '{pose_name}'" + (f" (no answer from servo {', '.join(map(str, missing))})" if missing else ""),
    )
    return saved
