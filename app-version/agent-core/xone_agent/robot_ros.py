"""ROS 2 robots through rosbridge (the ``rosbridge_server`` WebSocket, port 9090 by default).

Most ROS 2 humanoids (Unitree G1/H1, Booster, research robots, NAO/Pepper with a ROS
driver) can run rosbridge; XMANDE then publishes to topics and calls services over Wi-Fi with
plain JSON, without ROS installed on this PC.

Safety lives here too: velocity commands (geometry_msgs Twist) are clamped to the robot's
speed limit, repeated publishing is capped in time, and a zero Twist is always sent when a
walk ends, is stopped, or fails.
"""

from __future__ import annotations

import asyncio
import copy
import itertools
import json
import re
from typing import Any, Callable

import websockets

MAX_PUBLISH_S = 10.0
MAX_RATE_HZ = 50.0
DEFAULT_PORT = 9090
_URL = re.compile(r"^(wss?)://([A-Za-z0-9.\-]+|\[[0-9a-fA-F:]+\])(?::(\d{1,5}))?/?$")
_ids = itertools.count(1)


class RosError(RuntimeError):
    """rosbridge unreachable, or a call failed."""


def normalize_url(raw: str) -> str:
    """"192.168.1.50" -> "ws://192.168.1.50:9090"; only ws:// and wss:// with a host and port."""
    raw = str(raw or "").strip()
    if not raw:
        raise ValueError("Enter the robot's address, e.g. 192.168.1.50.")
    if "://" not in raw:
        raw = f"ws://{raw}"
    m = _URL.match(raw)
    if not m:
        raise ValueError(f"'{raw}' isn't a rosbridge address (expected e.g. ws://192.168.1.50:9090).")
    port = int(m.group(3) or DEFAULT_PORT)
    if not 1 <= port <= 65535:
        raise ValueError("The port must be between 1 and 65535.")
    return f"{m.group(1)}://{m.group(2)}:{port}"


def is_twist(msg_type: str) -> bool:
    return str(msg_type).rstrip("/").split("/")[-1] in ("Twist", "TwistStamped")


def clamp_twist(msg: dict[str, Any], max_speed: float, max_turn: float) -> dict[str, Any]:
    """Limit every linear component to ±max_speed (m/s) and angular to ±max_turn (rad/s)."""
    out = copy.deepcopy(msg)
    body = out.get("twist", out) if isinstance(out.get("twist"), dict) else out
    for part, limit in (("linear", max_speed), ("angular", max_turn)):
        vec = body.get(part)
        if isinstance(vec, dict):
            for axis in ("x", "y", "z"):
                try:
                    v = float(vec.get(axis, 0) or 0)
                except (TypeError, ValueError):
                    v = 0.0
                vec[axis] = max(-limit, min(limit, v))
    return out


ZERO_TWIST: dict[str, Any] = {"linear": {"x": 0.0, "y": 0.0, "z": 0.0}, "angular": {"x": 0.0, "y": 0.0, "z": 0.0}}

# Tests swap this for a fake rosbridge.
connect: Callable[..., Any] = websockets.connect


class Session:
    """One rosbridge connection."""

    def __init__(self, url: str) -> None:
        self.url = normalize_url(url)
        self._ws: Any = None
        self._advertised: set[str] = set()

    async def __aenter__(self) -> "Session":
        try:
            self._ws = await asyncio.wait_for(connect(self.url, open_timeout=5, close_timeout=2), timeout=6)
        except (OSError, asyncio.TimeoutError, websockets.exceptions.WebSocketException) as exc:
            raise RosError(
                f"Can't reach rosbridge at {self.url}. Check the robot is on the same Wi-Fi and rosbridge is running "
                "(ros2 launch rosbridge_server rosbridge_websocket_launch.xml)."
            ) from exc
        return self

    async def __aexit__(self, *exc: object) -> None:
        if self._ws is not None:
            await self._ws.close()

    async def _send(self, payload: dict[str, Any]) -> None:
        await self._ws.send(json.dumps(payload))

    async def publish(self, topic: str, msg_type: str, msg: dict[str, Any]) -> None:
        if topic not in self._advertised:
            await self._send({"op": "advertise", "topic": topic, "type": msg_type})
            self._advertised.add(topic)
        await self._send({"op": "publish", "topic": topic, "msg": msg})

    async def call(self, service: str, args: dict[str, Any] | None = None, srv_type: str | None = None, timeout: float = 10.0) -> Any:
        call_id = f"xone-{next(_ids)}"
        req: dict[str, Any] = {"op": "call_service", "id": call_id, "service": service, "args": args or {}}
        if srv_type:
            req["type"] = srv_type
        await self._send(req)

        async def _wait() -> Any:
            while True:
                data = json.loads(await self._ws.recv())
                if data.get("op") == "service_response" and data.get("id") == call_id:
                    return data

        try:
            data = await asyncio.wait_for(_wait(), timeout)
        except asyncio.TimeoutError as exc:
            raise RosError(f"{service} didn't answer within {timeout:.0f} s.") from exc
        if data.get("result") is False:
            raise RosError(f"{service} failed: {str(data.get('values'))[:300]}")
        return data.get("values")


async def probe(url: str) -> dict[str, Any]:
    """What the robot offers: its topics with types, and its services (types for up to 40)."""
    async with Session(url) as ros:
        topics = await ros.call("/rosapi/topics", timeout=5) or {}
        names, types = list(topics.get("topics", [])), list(topics.get("types", []))
        services: list[dict[str, str]] = []
        try:
            for name in list((await ros.call("/rosapi/services", timeout=5) or {}).get("services", []))[:40]:
                if name.startswith("/rosapi") or "/rosbridge" in name or name.endswith(("parameters", "parameter_types", "parameters_atomically", "describe_parameters")):
                    continue
                kind = (await ros.call("/rosapi/service_type", {"service": name}, timeout=3) or {}).get("type", "")
                services.append({"name": name, "type": kind})
        except RosError:
            pass
        return {"url": ros.url, "topics": [{"name": n, "type": t} for n, t in zip(names, types)], "services": services}


async def run_action(url: str, action: dict[str, Any], *, max_speed: float, max_turn: float) -> str:
    """Run one saved ROS action. Cancelling it mid-walk still sends a zero Twist."""
    kind = action.get("type")
    async with Session(url) as ros:
        if kind == "service":
            values = await ros.call(action["service"], action.get("args") or {}, action.get("srv_type") or None)
            message = values.get("message") if isinstance(values, dict) else None
            return f"called {action['service']}" + (f" ({str(message)[:200]})" if message else "")
        if kind != "publish":
            raise ValueError(f"Unknown ROS action type '{kind}'.")
        topic, msg_type = action["topic"], action["msg_type"]
        msg = action.get("msg") or {}
        twist = is_twist(msg_type)
        if twist:
            msg = clamp_twist(msg, max_speed, max_turn)
        duration = max(0.0, min(MAX_PUBLISH_S, float(action.get("duration_s") or 0)))
        if duration == 0:
            await ros.publish(topic, msg_type, msg)
            return f"published to {topic}"
        period = 1.0 / max(1.0, min(MAX_RATE_HZ, float(action.get("rate_hz") or 10)))
        try:
            loop = asyncio.get_running_loop()
            end = loop.time() + duration
            while loop.time() < end:
                await ros.publish(topic, msg_type, msg)
                await asyncio.sleep(period)
        finally:
            if twist:
                await asyncio.shield(ros.publish(topic, msg_type, _zero_like(msg)))
        return f"published to {topic} for {duration:g} s"


def _zero_like(msg: dict[str, Any]) -> dict[str, Any]:
    if isinstance(msg.get("twist"), dict):
        return {**msg, "twist": copy.deepcopy(ZERO_TWIST)}
    return copy.deepcopy(ZERO_TWIST)


async def stop(url: str, twist_topics: list[tuple[str, str]], stop_action: dict[str, Any] | None) -> str:
    """Zero velocity on every walking topic, then the robot's own stop action if it has one."""
    async with Session(url) as ros:
        for topic, msg_type in twist_topics:
            zero = {"header": {}, "twist": copy.deepcopy(ZERO_TWIST)} if msg_type.endswith("TwistStamped") else copy.deepcopy(ZERO_TWIST)
            await ros.publish(topic, msg_type, zero)
        if stop_action and stop_action.get("type") == "service":
            await ros.call(stop_action["service"], stop_action.get("args") or {}, stop_action.get("srv_type") or None)
        elif stop_action and stop_action.get("type") == "publish":
            await ros.publish(stop_action["topic"], stop_action["msg_type"], stop_action.get("msg") or {})
    return "stopped"
