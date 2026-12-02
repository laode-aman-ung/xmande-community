from __future__ import annotations

import asyncio
import json

import pytest
from conftest import login_headers
from fastapi.testclient import TestClient

from xone_agent import actuator_log, robot_ros, robot_servo, robots
from xone_agent.tools.robot_tools import RobotActionTool, RobotListTool, RobotStopTool


# --- Fakes ---

class FakeLxBus:
    """A Hiwonder/LewanSoul bus: answers position reads, remembers every packet."""

    def __init__(self, positions: dict[int, int], echo: bool = False) -> None:
        self.positions = dict(positions)
        self.packets: list[bytes] = []
        self.echo = echo
        self._out = b""

    def write(self, data: bytes) -> int:
        self.packets.append(bytes(data))
        if self.echo:
            self._out += data
        sid, cmd = data[2], data[4]
        if cmd == 28 and sid in self.positions:
            body = bytes([sid, 5, 28]) + self.positions[sid].to_bytes(2, "little", signed=True)
            self._out += b"\x55\x55" + body + bytes([(~sum(body)) & 0xFF])
        if cmd == 1:
            self.positions[sid] = int.from_bytes(data[5:7], "little")
        return len(data)

    def read(self, size: int = 1) -> bytes:
        out, self._out = self._out[:size], self._out[size:]
        return out

    def reset_input_buffer(self) -> None:
        self._out = b""

    def close(self) -> None:
        pass

    def commands(self) -> list[tuple[int, int]]:
        return [(p[2], p[4]) for p in self.packets]


class FakeRosbridge:
    """Records what XONE sends; answers service calls."""

    def __init__(self) -> None:
        self.sent: list[dict] = []
        self.services: dict[str, dict] = {}
        self._replies: asyncio.Queue = asyncio.Queue()

    async def __call__(self, url, **kwargs):
        self.url = url
        return self

    async def send(self, raw: str) -> None:
        msg = json.loads(raw)
        self.sent.append(msg)
        if msg["op"] == "call_service":
            values = self.services.get(msg["service"], {"success": True, "message": "ok"})
            await self._replies.put(json.dumps({"op": "service_response", "id": msg["id"], "result": True, "values": values}))

    async def recv(self) -> str:
        return await self._replies.get()

    async def close(self) -> None:
        pass

    def published(self, topic: str) -> list[dict]:
        return [m["msg"] for m in self.sent if m["op"] == "publish" and m["topic"] == topic]


@pytest.fixture()
def data(monkeypatch, tmp_path):
    monkeypatch.setenv("XONE_DATA_DIR", str(tmp_path))
    monkeypatch.delenv("XONE_AGENT_TOKEN", raising=False)
    robots._running.clear()
    robots._last.clear()


@pytest.fixture()
def lx(data, monkeypatch):
    bus = FakeLxBus({1: 500, 2: 300, 3: 700})
    monkeypatch.setattr(robot_servo, "open_serial", lambda port, baud, timeout: bus)
    return bus


@pytest.fixture()
def ros(data, monkeypatch):
    fake = FakeRosbridge()
    monkeypatch.setattr(robot_ros, "connect", fake)
    return fake


def servo_robot(user_id: int = 1, **extra):
    return robots.upsert(
        user_id,
        {
            "name": "Robo",
            "kind": "servo",
            "port": "COM5",
            "protocol": "lx16a",
            "servos": [1, 2, 3],
            "limits": {"2": [100, 900]},
            "actions": {
                "stand": {"type": "pose", "positions": {"1": 500, "2": 500, "3": 500}, "time_ms": 200},
                "arm_up": {"type": "pose", "positions": {"2": 800}, "time_ms": 150},
                "wave": {"type": "sequence", "steps": ["arm_up", "stand"], "time_ms": 150, "repeat": 2},
            },
            **extra,
        },
    )


def ros_robot(user_id: int = 1):
    return robots.upsert(
        user_id,
        {
            "name": "G1",
            "kind": "ros2",
            "url": "192.168.1.50",
            "max_speed": 0.3,
            "actions": {
                "walk_forward": {"type": "publish", "topic": "/cmd_vel", "msg_type": "geometry_msgs/msg/Twist", "msg": {"linear": {"x": 2.0}}, "duration_s": 0.3, "rate_hz": 20},
                "stand": {"type": "service", "service": "/stand_up", "srv_type": "std_srvs/srv/Trigger"},
            },
        },
    )


# --- Packets ---

def test_packets_match_the_protocols():
    # Dynamixel 2.0 ping of ID 1, checked against the CRC in Robotis's documentation.
    assert robot_servo._dxl_packet(1, 0x01) == bytes.fromhex("FFFFFD0001030001194E")
    # LX-16A: move servo 1 to 500 in 1000 ms.
    assert robot_servo._lx_packet(1, 1, (500).to_bytes(2, "little") + (1000).to_bytes(2, "little")) == bytes.fromhex("5555010701F401E80316")
    # Feetech: read 2 bytes of present position (address 56) from servo 1.
    assert robot_servo._ft_packet(1, 0x02, bytes([56, 2])) == bytes.fromhex("FFFF0104023802BE")


def test_reads_positions_even_through_an_echoing_adapter(data, monkeypatch):
    bus = FakeLxBus({1: 512, 7: -20}, echo=True)
    monkeypatch.setattr(robot_servo, "open_serial", lambda port, baud, timeout: bus)
    assert robot_servo.scan("COM5", 115200, "lx16a", max_id=8) == {1: 512, 7: -20}


# --- Store and safety rules ---

def test_validation_keeps_motions_safe(lx):
    robot = servo_robot()
    assert set(robot.actions) == {"stand", "arm_up", "wave"}
    with pytest.raises(ValueError, match="outside its limits"):
        servo_robot(actions={"bad": {"type": "pose", "positions": {"2": 950}}})
    with pytest.raises(ValueError, match="isn't one of this robot's servos"):
        servo_robot(actions={"bad": {"type": "pose", "positions": {"9": 500}}})
    with pytest.raises(ValueError, match="unknown pose"):
        servo_robot(actions={"bad": {"type": "sequence", "steps": ["nope"]}})
    fast = servo_robot(actions={"snap": {"type": "pose", "positions": {"1": 10}, "time_ms": 1}})
    assert fast.actions["snap"]["time_ms"] == robot_servo.MIN_MOVE_MS  # never an instant snap
    with pytest.raises(ValueError, match="ROS topic"):
        robots.upsert(1, {"name": "X", "kind": "ros2", "url": "10.0.0.2", "actions": {"a": {"type": "publish", "topic": "cmd vel; rm", "msg_type": "geometry_msgs/msg/Twist"}}})
    with pytest.raises(ValueError, match="duration"):
        robots.upsert(1, {"name": "X", "kind": "ros2", "url": "10.0.0.2", "actions": {"a": {"type": "publish", "topic": "/cmd_vel", "msg_type": "geometry_msgs/msg/Twist", "duration_s": 60}}})
    assert robots.upsert(1, {"name": "X", "kind": "ros2", "url": "10.0.0.2", "max_speed": 9}).max_speed == robots.HARD_MAX_SPEED
    assert robot_ros.normalize_url("10.0.0.2") == "ws://10.0.0.2:9090"
    with pytest.raises(ValueError):
        robot_ros.normalize_url("http://evil/x")
    assert robots.find(2, "robo") is None  # another XONE user's robots are separate


# --- Servo motions ---

async def test_servo_sequence_plays_every_pose(lx):
    robot = servo_robot()
    assert "started 'wave'" in await robots.start_action(1, robot, "wave", "user")
    with pytest.raises(robots.RobotBusy):
        await robots.start_action(1, robot, "stand", "user")  # one motion at a time
    await robots.wait_idle(1, robot)
    moves = [(p[2], int.from_bytes(p[5:7], "little")) for p in lx.packets if p[4] == 1]
    assert moves == [(2, 800), (1, 500), (2, 500), (3, 500)] * 2
    assert robots.status(1, robot)["last"]["ok"] is True
    assert actuator_log.read_log(1)[0]["result"] == "Robo: 'wave' done"


async def test_stop_halts_a_servo_motion_and_keeps_torque_on(lx):
    robot = servo_robot(actions={
        "a": {"type": "pose", "positions": {"1": 100}, "time_ms": 2000},
        "b": {"type": "pose", "positions": {"1": 900}, "time_ms": 2000},
        "slow": {"type": "sequence", "steps": ["a", "b"], "time_ms": 2000},
    })
    await robots.start_action(1, robot, "slow", "assistant")
    await asyncio.sleep(0.1)
    assert "was doing 'slow'" in await robots.stop(1, robot, "user")
    cmds = lx.commands()
    assert (1, 12) in cmds  # SERVO_MOVE_STOP
    assert all(c != 31 for _, c in cmds)  # never unloaded: a humanoid must not go limp
    assert [int.from_bytes(p[5:7], "little") for p in lx.packets if p[4] == 1] == [100]  # 'b' never sent


async def test_relax_and_record_a_pose(lx):
    robot = servo_robot()
    assert "relaxed" in await robots.set_torque(1, robot, False)
    assert (1, 31) in lx.commands()
    lx.positions.update({1: 610, 2: 420, 3: 380})
    saved = await robots.record_pose(1, robot, "Hands Up")
    assert saved.actions["hands-up"]["positions"] == {"1": 610, "2": 420, "3": 380}


# --- ROS 2 ---

async def test_ros_walk_is_clamped_and_always_ends_at_zero(ros):
    robot = ros_robot()
    await robots.start_action(1, robot, "walk_forward", "user")
    await robots.wait_idle(1, robot)
    sent = ros.published("/cmd_vel")
    assert len(sent) >= 2 and sent[0]["linear"]["x"] == 0.3  # 2.0 m/s asked, clamped to the limit
    assert sent[-1] == robot_ros.ZERO_TWIST
    assert ros.url == "ws://192.168.1.50:9090"

    await robots.start_action(1, robot, "stand", "user")
    await robots.wait_idle(1, robot)
    assert any(m["op"] == "call_service" and m["service"] == "/stand_up" for m in ros.sent)
    assert "called /stand_up (ok)" in robots.status(1, robot)["last"]["result"]


async def test_ros_stop_cancels_a_walk(ros):
    robot = robots.upsert(1, {"name": "G1", "kind": "ros2", "url": "10.0.0.2", "actions": {
        "walk": {"type": "publish", "topic": "/cmd_vel", "msg_type": "geometry_msgs/msg/Twist", "msg": {"linear": {"x": 0.2}}, "duration_s": 8},
    }})
    await robots.start_action(1, robot, "walk", "assistant")
    await asyncio.sleep(0.2)
    assert "was doing 'walk'" in await robots.stop(1, robot, "assistant")
    assert ros.published("/cmd_vel")[-1] == robot_ros.ZERO_TWIST
    assert robots.running(1, robot) is None
    assert robots.status(1, robot)["last"]["result"] == "G1: 'walk' stopped"


async def test_ros_probe_lists_topics_and_services(ros):
    ros.services = {
        "/rosapi/topics": {"topics": ["/cmd_vel", "/battery"], "types": ["geometry_msgs/msg/Twist", "sensor_msgs/msg/BatteryState"]},
        "/rosapi/services": {"services": ["/stand_up", "/rosapi/topics", "/node/get_parameters"]},
        "/rosapi/service_type": {"type": "std_srvs/srv/Trigger"},
    }
    found = await robot_ros.probe("10.0.0.2")
    assert found["topics"][0] == {"name": "/cmd_vel", "type": "geometry_msgs/msg/Twist"}
    assert found["services"] == [{"name": "/stand_up", "type": "std_srvs/srv/Trigger"}]


# --- Assistant tools ---

async def test_assistant_motions_need_approval_but_stopping_never_does(lx):
    servo_robot(user_id=3)
    assert RobotActionTool.requires_approval is True
    assert getattr(RobotStopTool, "requires_approval", False) is False
    assert getattr(RobotListTool, "requires_approval", False) is False
    listed = json.loads(await RobotListTool(user_id=3).invoke({}))
    assert listed["robots"][0]["actions"] == ["arm_up", "stand", "wave"]
    assert "started 'stand'" in await RobotActionTool(user_id=3).invoke({"robot": "robo", "action": "stand"})
    assert "Stopped Robo" in await RobotStopTool(user_id=3).invoke({})
    assert {e["source"] for e in actuator_log.read_log(3)} == {"assistant"}


# --- Routes ---

def test_routes_need_login_and_are_per_user(lx):
    from xone_agent.server import app

    client = TestClient(app)
    assert client.get("/robots").status_code == 401
    assert client.post("/robots/stop-all").status_code == 401
    found = client.post("/robots/servo/scan", json={"port": "COM5", "protocol": "lx16a"}, headers=login_headers(1)).json()
    assert [s["id"] for s in found["servos"]] == [1, 2, 3] and found["baud_rate"] == 115200
    created = client.post("/robots", json={"name": "Robo", "kind": "servo", "port": "COM5", "servos": [1, 2, 3]}, headers=login_headers(1))
    assert created.status_code == 200 and created.json()["running"] is None
    assert client.get("/robots", headers=login_headers(2)).json() == []
    assert client.post("/robots/robo/pose", json={"name": "stand"}, headers=login_headers(1)).json()["actions"]["stand"]["type"] == "pose"
    assert client.post("/robots/robo/action", json={"action": "fly"}, headers=login_headers(1)).status_code == 400
    assert client.post("/robots/stop-all", headers=login_headers(1)).json()["results"] == ["Stopped Robo."]
    assert client.post("/robots", json={"name": "Bad", "kind": "servo", "port": "COM5; del", "servos": []}, headers=login_headers(1)).status_code == 400
