"""Bus servos of hobby humanoids, over a USB (or Bluetooth) serial port.

Four ways to talk to them:

- ``lx16a``: Hiwonder / LewanSoul bus servos (LX-16A, LX-224, HTD-45H…), positions 0-1000;
- ``feetech``: Feetech STS/SMS servos (STS3215…), positions 0-4095;
- ``dynamixel``: Robotis Dynamixel X series on Protocol 2.0, positions 0-4095;
- ``text``: the user's own board (ESP32, Arduino) reading plain lines:
  ``M 1:500 2:620 T800`` (move servos 1 and 2 in 800 ms), ``STOP``, ``TORQUE 0`` / ``TORQUE 1``
  and ``POS?``, answered with ``1:500 2:620``.

A ``Bus`` wraps one open port. Everything here is blocking; robots.py runs it in a thread.
The serial port factory is swappable so tests can talk to a fake bus.
"""

from __future__ import annotations

import math
import time
from typing import Any, Callable, Literal, Protocol as TypingProtocol

ServoProtocol = Literal["lx16a", "feetech", "dynamixel", "text"]
PROTOCOLS: tuple[ServoProtocol, ...] = ("lx16a", "feetech", "dynamixel", "text")
RANGE: dict[str, tuple[int, int]] = {"lx16a": (0, 1000), "feetech": (0, 4095), "dynamixel": (0, 4095), "text": (0, 4095)}
DEFAULT_BAUD: dict[str, int] = {"lx16a": 115200, "feetech": 1_000_000, "dynamixel": 57600, "text": 115200}
MIN_MOVE_MS = 100  # never snap a joint instantly
MAX_MOVE_MS = 30_000


class ServoError(RuntimeError):
    """The bus didn't answer, or answered with garbage."""


class SerialLike(TypingProtocol):
    def write(self, data: bytes) -> Any: ...
    def read(self, size: int = 1) -> bytes: ...
    def reset_input_buffer(self) -> None: ...
    def close(self) -> None: ...


def _open_pyserial(port: str, baud_rate: int, timeout: float) -> SerialLike:
    import serial  # pyserial

    try:
        return serial.Serial(port, baud_rate, timeout=timeout, write_timeout=1)
    except serial.SerialException as exc:
        raise ServoError(f"Can't open {port}: {exc}. Is the robot plugged in, and is no other program using the port?") from exc


# Tests replace this with a fake bus.
open_serial: Callable[[str, int, float], SerialLike] = _open_pyserial


# --- Packets ---

def _lx_packet(sid: int, cmd: int, params: bytes = b"") -> bytes:
    length = len(params) + 3
    body = bytes([sid, length, cmd]) + params
    return b"\x55\x55" + body + bytes([(~sum(body)) & 0xFF])


def _ft_packet(sid: int, instr: int, params: bytes = b"") -> bytes:
    length = len(params) + 2
    body = bytes([sid, length, instr]) + params
    return b"\xff\xff" + body + bytes([(~sum(body)) & 0xFF])


def _crc16(data: bytes) -> int:
    """Dynamixel Protocol 2.0 CRC (CRC-16/BUYPASS: poly 0x8005, init 0, not reflected)."""
    crc = 0
    for byte in data:
        crc ^= byte << 8
        for _ in range(8):
            crc = ((crc << 1) ^ 0x8005) if crc & 0x8000 else (crc << 1)
            crc &= 0xFFFF
    return crc


def _dxl_packet(sid: int, instr: int, params: bytes = b"") -> bytes:
    length = len(params) + 3
    head = b"\xff\xff\xfd\x00" + bytes([sid, length & 0xFF, length >> 8, instr]) + params
    crc = _crc16(head)
    return head + bytes([crc & 0xFF, crc >> 8])


def _u16(v: int) -> bytes:
    return int(v).to_bytes(2, "little")


def _u32(v: int) -> bytes:
    return int(v).to_bytes(4, "little", signed=False)


class Bus:
    """One open serial port speaking one servo protocol."""

    def __init__(self, port: str, baud_rate: int, protocol: str, *, timeout: float = 0.05) -> None:
        if protocol not in PROTOCOLS:
            raise ValueError(f"Unknown servo protocol '{protocol}'. Use one of: {', '.join(PROTOCOLS)}.")
        self.protocol = protocol
        self._wait = max(0.03, timeout * 3)  # how long a reply may take
        self._io = open_serial(port, int(baud_rate), timeout)

    def close(self) -> None:
        self._io.close()

    def __enter__(self) -> "Bus":
        return self

    def __exit__(self, *exc: object) -> None:
        self.close()

    # --- low level ---

    def _send(self, packet: bytes) -> None:
        self._io.reset_input_buffer()
        self._io.write(packet)

    def _read(self, n: int) -> bytes:
        out = b""
        deadline = time.monotonic() + self._wait
        while len(out) < n and time.monotonic() < deadline:
            chunk = self._io.read(n - len(out))
            if chunk:
                out += chunk
        return out

    def _request(self, packet: bytes, reply_len: int) -> bytes:
        """Send and read a reply. One-wire adapters echo what we sent first: skip that."""
        self._send(packet)
        data = self._read(len(packet) + reply_len)
        if not data:  # nobody there
            return b""
        if data.startswith(packet):
            data = data[len(packet):]
        if len(data) < reply_len:
            data += self._read(reply_len - len(data))
        return data[:reply_len] if len(data) >= reply_len else data

    # --- operations ---

    def read_position(self, sid: int) -> int | None:
        """Present position of one servo, or None when it doesn't answer."""
        if self.protocol == "lx16a":
            r = self._request(_lx_packet(sid, 28), 8)  # 55 55 id 05 1c lo hi chk
            if len(r) == 8 and r[:2] == b"\x55\x55" and r[2] == sid and r[4] == 28 and r[7] == (~sum(r[2:7])) & 0xFF:
                return int.from_bytes(r[5:7], "little", signed=True)
            return None
        if self.protocol == "feetech":
            r = self._request(_ft_packet(sid, 0x02, bytes([56, 2])), 8)  # ff ff id 04 err lo hi chk
            if len(r) == 8 and r[:2] == b"\xff\xff" and r[2] == sid and r[7] == (~sum(r[2:7])) & 0xFF:
                return int.from_bytes(r[5:7], "little") & 0x7FFF
            return None
        if self.protocol == "dynamixel":
            r = self._request(_dxl_packet(sid, 0x02, _u16(132) + _u16(4)), 15)  # header(4) id len(2) 55 err pos(4) crc(2)
            if len(r) == 15 and r[:4] == b"\xff\xff\xfd\x00" and r[4] == sid and r[7] == 0x55 and _crc16(r[:13]) == int.from_bytes(r[13:15], "little"):
                return int.from_bytes(r[9:13], "little", signed=True)
            return None
        positions = self.read_all_text()
        return positions.get(sid)

    def read_all_text(self) -> dict[int, int]:
        self._send(b"POS?\n")
        raw = b""
        deadline = time.monotonic() + 0.4
        while time.monotonic() < deadline and not raw.endswith(b"\n"):
            raw += self._io.read(64)
        out: dict[int, int] = {}
        for part in raw.decode("ascii", "ignore").split():
            sid, _, pos = part.partition(":")
            if sid.isdigit() and pos.lstrip("-").isdigit():
                out[int(sid)] = int(pos)
        return out

    def read_positions(self, ids: list[int]) -> dict[int, int]:
        if self.protocol == "text":
            got = self.read_all_text()
            return {i: got[i] for i in ids if i in got}
        out: dict[int, int] = {}
        for sid in ids:
            pos = self.read_position(sid)
            if pos is not None:
                out[sid] = pos
        return out

    def move(self, positions: dict[int, int], time_ms: int) -> None:
        """Send every servo towards its target, arriving in about ``time_ms``."""
        time_ms = max(MIN_MOVE_MS, min(MAX_MOVE_MS, int(time_ms)))
        if self.protocol == "text":
            parts = " ".join(f"{sid}:{pos}" for sid, pos in sorted(positions.items()))
            self._send(f"M {parts} T{time_ms}\n".encode("ascii"))
            return
        for sid, pos in sorted(positions.items()):
            if self.protocol == "lx16a":
                self._send(_lx_packet(sid, 1, _u16(pos) + _u16(time_ms)))
            elif self.protocol == "feetech":
                # STS servos move at a speed, not in a time: work out the speed from the distance.
                now = self.read_position(sid)
                distance = abs(pos - now) if now is not None else 400
                speed = max(50, min(3000, math.ceil(distance / (time_ms / 1000))))
                self._send(_ft_packet(sid, 0x03, bytes([42]) + _u16(pos) + _u16(0) + _u16(speed)))
            else:  # dynamixel: profile velocity (0.229 rpm units) from the distance, then the goal
                now = self.read_position(sid)
                distance = abs(pos - now) if now is not None else 400
                rpm = distance / 4096 / (time_ms / 60_000)
                velocity = max(1, min(1023, math.ceil(rpm / 0.229)))
                self._send(_dxl_packet(sid, 0x03, _u16(112) + _u32(velocity)))
                self._send(_dxl_packet(sid, 0x03, _u16(116) + _u32(pos)))
            time.sleep(0.002)  # let a half-duplex bus turn around

    def torque(self, ids: list[int], on: bool) -> None:
        if self.protocol == "text":
            self._send(f"TORQUE {1 if on else 0}\n".encode("ascii"))
            return
        for sid in ids:
            if self.protocol == "lx16a":
                self._send(_lx_packet(sid, 31, bytes([1 if on else 0])))
            elif self.protocol == "feetech":
                self._send(_ft_packet(sid, 0x03, bytes([40, 1 if on else 0])))
            else:
                self._send(_dxl_packet(sid, 0x03, _u16(64) + bytes([1 if on else 0])))
            time.sleep(0.002)

    def stop(self, ids: list[int]) -> None:
        """Halt where they are now (torque stays on: a humanoid must not go limp and fall)."""
        if self.protocol == "text":
            self._send(b"STOP\n")
            return
        if self.protocol == "lx16a":
            for sid in ids:
                self._send(_lx_packet(sid, 12))
                time.sleep(0.002)
            return
        here = self.read_positions(ids)
        for sid, pos in here.items():
            if self.protocol == "feetech":
                self._send(_ft_packet(sid, 0x03, bytes([42]) + _u16(pos)))
            else:
                self._send(_dxl_packet(sid, 0x03, _u16(116) + _u32(pos)))
            time.sleep(0.002)


def scan(port: str, baud_rate: int, protocol: str, max_id: int = 30) -> dict[int, int]:
    """Which servo IDs answer on the bus, with their present positions."""
    with Bus(port, baud_rate, protocol, timeout=0.01) as bus:
        if protocol == "text":
            return bus.read_all_text()
        return bus.read_positions(list(range(1, max_id + 1)))
