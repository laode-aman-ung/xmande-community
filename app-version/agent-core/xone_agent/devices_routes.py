"""FastAPI routes for local hardware actuators (printers & WIA scanners)."""

from __future__ import annotations

import asyncio
from dataclasses import asdict
from pathlib import Path

from fastapi import APIRouter, HTTPException
from pydantic import BaseModel

from . import actuator_log, android_control, ble_devices, bluetooth_classic, devices, experience, ocr, scan_processor, serial_devices, usb_bridge
from .identity import CurrentUser

router = APIRouter(prefix="/devices", tags=["devices"])


class PrintRequest(BaseModel):
    file_path: str
    printer_name: str | None = None


class ScanRequest(BaseModel):
    device_id: str | None = None
    run_ocr: bool = False


class AdbPairRequest(BaseModel):
    serial: str | None = None
    mode: str = "scan"
    open_browser: bool = True


class SerialSendRequest(BaseModel):
    port: str
    data: str
    baud_rate: int = 9600
    append_newline: bool = True
    read_timeout_ms: int = 800


@router.get("/printers")
async def get_printers(user_id: CurrentUser) -> dict:
    printers = [asdict(p) for p in await devices.list_printers()]
    return {"printers": experience.rank_items("printer", printers, "name")}


@router.post("/print")
async def print_document(req: PrintRequest, user_id: CurrentUser) -> dict[str, str]:
    """The user's own click (the Assistant's Print card, or a file they picked)."""
    target = req.printer_name or "default"
    value = {"file": Path(req.file_path).name, "printer": target}
    try:
        message = await devices.print_file(req.file_path, req.printer_name)
    except FileNotFoundError as exc:
        actuator_log.record(user_id, "printer", "print", value, "user", False, str(exc))
        raise HTTPException(status_code=404, detail=str(exc)) from exc
    except ValueError as exc:
        actuator_log.record(user_id, "printer", "print", value, "user", False, str(exc))
        raise HTTPException(status_code=400, detail=str(exc)) from exc
    except Exception as exc:  # noqa: BLE001
        experience.record_outcome("printer", target, label=target, success=False, context=req.file_path)
        actuator_log.record(user_id, "printer", "print", value, "user", False, str(exc))
        raise HTTPException(status_code=500, detail=str(exc)) from exc
    experience.record_outcome("printer", target, label=target, success=True, context=req.file_path)
    actuator_log.record(user_id, "printer", "print", value, "user", True, message)
    return {"status": "printed", "message": message}


@router.get("/scanners")
async def get_scanners(user_id: CurrentUser) -> dict:
    scanners = [asdict(s) for s in await devices.list_scanners()]
    return {"scanners": experience.rank_items("scanner", scanners, "device_id")}


@router.post("/scan")
async def scan_document(req: ScanRequest, user_id: CurrentUser) -> dict:
    target = req.device_id or "default"
    try:
        result = await devices.scan_from_wia(user_id, req.device_id)
    except Exception as exc:  # noqa: BLE001
        experience.record_outcome("scanner", target, label=target, success=False)
        actuator_log.record(user_id, "scanner", "scan", {"scanner": target}, "user", False, str(exc))
        raise HTTPException(status_code=500, detail=str(exc)) from exc
    experience.record_outcome("scanner", target, label=target, success=True, context=result.filename)
    actuator_log.record(user_id, "scanner", "scan", {"scanner": target}, "user", True, f"Scanned {result.filename}")

    ocr_text: str | None = None
    if req.run_ocr:
        try:
            ocr_text = await asyncio.to_thread(ocr.image_to_text, Path(result.path))
        except Exception:  # noqa: BLE001
            ocr_text = None

    return {
        "path": result.path,
        "filename": result.filename,
        "data_url": result.data_url,
        "ocr_text": ocr_text,
    }


class ScanDetectRequest(BaseModel):
    data_url: str


class ScanProcessRequest(BaseModel):
    data_url: str
    corners: list[list[float]] | None = None
    rotate_deg: int = 0
    filter_mode: str = "clean_color"
    dpi: int = 200
    page_size: str = "auto"


@router.post("/scan/detect")
async def detect_scan_corners(req: ScanDetectRequest, user_id: CurrentUser) -> dict:
    try:
        raw = scan_processor.decode_data_url(req.data_url)
        return await asyncio.to_thread(scan_processor.detect_document_corners, raw)
    except Exception as exc:  # noqa: BLE001
        raise HTTPException(status_code=400, detail=str(exc)) from exc


@router.post("/scan/process")
async def process_scan(req: ScanProcessRequest, user_id: CurrentUser) -> dict:
    try:
        raw = scan_processor.decode_data_url(req.data_url)
        return await asyncio.to_thread(
            scan_processor.process_scan_image,
            raw,
            corners=req.corners,
            rotate_deg=req.rotate_deg,
            filter_mode=req.filter_mode,
            dpi=req.dpi,
            page_size=req.page_size,
        )
    except Exception as exc:  # noqa: BLE001
        raise HTTPException(status_code=400, detail=str(exc)) from exc


@router.get("/adb")
async def get_adb_devices(user_id: CurrentUser) -> dict:
    devs = [asdict(d) for d in await usb_bridge.list_adb_devices()]
    return {"devices": experience.rank_items("adb", devs, "serial")}


@router.post("/adb/pair")
async def pair_adb_device(req: AdbPairRequest, user_id: CurrentUser) -> dict:
    try:
        res = await usb_bridge.pair_adb_mobile(user_id, serial=req.serial, mode=req.mode, open_browser=req.open_browser)
        experience.record_outcome("adb", res["serial"], label=res["serial"], success=True, context=req.mode)
        return res
    except Exception as exc:  # noqa: BLE001
        if req.serial:
            experience.record_outcome("adb", req.serial, label=req.serial, success=False, context=req.mode)
        raise HTTPException(status_code=500, detail=str(exc)) from exc


@router.get("/serial")
async def get_serial_ports(user_id: CurrentUser) -> dict:
    ports = [asdict(p) for p in await usb_bridge.list_serial_ports()]
    return {"ports": experience.rank_items("serial", ports, "port")}


@router.post("/serial/send")
async def send_serial(req: SerialSendRequest, user_id: CurrentUser) -> dict:
    """The user's own click (a confirmation card or a raw send), logged as such."""
    value = {"port": req.port, "payload": req.data}
    try:
        res = await usb_bridge.serial_send(
            port=req.port,
            data=req.data,
            baud_rate=req.baud_rate,
            append_newline=req.append_newline,
            read_timeout_ms=req.read_timeout_ms,
        )
    except ValueError as exc:
        actuator_log.record(user_id, "serial", "send", value, "user", False, str(exc))
        raise HTTPException(status_code=400, detail=str(exc)) from exc
    except Exception as exc:  # noqa: BLE001
        experience.record_outcome("serial", req.port, label=req.port, success=False, context=req.data)
        actuator_log.record(user_id, "serial", "send", value, "user", False, str(exc))
        raise HTTPException(status_code=500, detail=str(exc)) from exc
    experience.record_outcome("serial", req.port, label=req.port, success=True, context=req.data)
    actuator_log.record(user_id, "serial", "send", value, "user", True, f"Sent to {req.port}")
    return res


# --- Saved serial devices (see serial_devices.py) ---


class SerialDeviceRequest(BaseModel):
    id: str | None = None
    name: str
    port: str
    baud_rate: int = 9600
    commands: dict[str, str]
    risk: str = "ask"
    newline: bool = True


class SerialDeviceCommandRequest(BaseModel):
    command: str


@router.get("/serial/devices")
async def list_serial_devices(user_id: CurrentUser) -> list[dict]:
    return [asdict(d) for d in serial_devices.list_devices(user_id)]


@router.post("/serial/devices")
async def save_serial_device(req: SerialDeviceRequest, user_id: CurrentUser) -> dict:
    try:
        device = serial_devices.upsert(
            user_id, req.name, req.port, req.commands, req.baud_rate, req.risk, req.newline, device_id=req.id
        )
    except ValueError as exc:
        raise HTTPException(status_code=400, detail=str(exc)) from exc
    return asdict(device)


@router.delete("/serial/devices/{device_id}")
async def delete_serial_device(device_id: str, user_id: CurrentUser) -> dict:
    if not serial_devices.delete(user_id, device_id):
        raise HTTPException(status_code=404, detail="Device not found")
    return {"status": "deleted"}


@router.post("/serial/devices/{device_id}/send")
async def send_serial_device_command(device_id: str, req: SerialDeviceCommandRequest, user_id: CurrentUser) -> dict:
    """The user's own button: always sent directly, whatever the device's risk."""
    device = serial_devices.find(user_id, device_id)
    if device is None:
        raise HTTPException(status_code=404, detail="Device not found")
    try:
        return {"result": await serial_devices.send_command(user_id, device, req.command, "user")}
    except ValueError as exc:
        raise HTTPException(status_code=400, detail=str(exc)) from exc
    except Exception as exc:  # noqa: BLE001
        raise HTTPException(status_code=502, detail=str(exc)) from exc


# --- Android actuator (see android_control.py) ---


class AndroidActionRequest(BaseModel):
    action: str
    value: str | None = None
    serial: str | None = None


@router.get("/android")
async def android_phones(user_id: CurrentUser) -> dict:
    phones = []
    for d in await usb_bridge.list_adb_devices():
        entry = asdict(d)
        if d.state == "device":
            try:
                entry.update(await asyncio.to_thread(android_control.status, d.serial))
            except android_control.AndroidError as exc:
                entry["error"] = str(exc)
        phones.append(entry)
    return {"adb_installed": usb_bridge.find_adb_executable() is not None, "phones": phones}


@router.post("/android/action")
async def android_action(req: AndroidActionRequest, user_id: CurrentUser) -> dict[str, str]:
    """The user's own click (the popup confirms reboot itself before calling this)."""
    try:
        result = await asyncio.to_thread(android_control.perform_logged, user_id, req.serial, req.action, req.value, "user")
    except android_control.AndroidError as exc:
        raise HTTPException(status_code=400, detail=str(exc)) from exc
    return {"result": result}


class AndroidWifiRequest(BaseModel):
    host: str
    port: int
    code: str | None = None  # pairing only


class AndroidDisconnectRequest(BaseModel):
    serial: str


@router.post("/android/wifi/pair")
async def android_wifi_pair(req: AndroidWifiRequest, user_id: CurrentUser) -> dict[str, str]:
    try:
        result = await asyncio.to_thread(android_control.wifi_logged, user_id, "wifi_pair", android_control.pair_wifi, req.host, req.port, req.code or "")
    except android_control.AndroidError as exc:
        raise HTTPException(status_code=400, detail=str(exc)) from exc
    return {"result": result}


@router.post("/android/wifi/connect")
async def android_wifi_connect(req: AndroidWifiRequest, user_id: CurrentUser) -> dict[str, str]:
    try:
        result = await asyncio.to_thread(android_control.wifi_logged, user_id, "wifi_connect", android_control.connect_wifi, req.host, req.port)
    except android_control.AndroidError as exc:
        raise HTTPException(status_code=400, detail=str(exc)) from exc
    return {"result": result}


@router.post("/android/wifi/disconnect")
async def android_wifi_disconnect(req: AndroidDisconnectRequest, user_id: CurrentUser) -> dict[str, str]:
    try:
        result = await asyncio.to_thread(android_control.wifi_logged, user_id, "wifi_disconnect", android_control.disconnect_wifi, req.serial)
    except android_control.AndroidError as exc:
        raise HTTPException(status_code=400, detail=str(exc)) from exc
    return {"result": result}


# --- Bluetooth LE devices (see ble_devices.py) ---


class BleDeviceRequest(BaseModel):
    id: str | None = None
    name: str
    address: str
    characteristic: str
    commands: dict[str, str]
    risk: str = "ask"
    with_response: bool = True
    readings: list[dict] = []


class BleCommandRequest(BaseModel):
    command: str


@router.get("/ble/scan")
async def ble_scan(user_id: CurrentUser) -> dict:
    try:
        return {"devices": await ble_devices.scan()}
    except ble_devices.BleError as exc:
        raise HTTPException(status_code=503, detail=str(exc)) from exc


@router.get("/ble/devices")
async def list_ble_devices(user_id: CurrentUser) -> list[dict]:
    return [asdict(d) for d in ble_devices.list_devices(user_id)]


@router.post("/ble/devices")
async def save_ble_device(req: BleDeviceRequest, user_id: CurrentUser) -> dict:
    try:
        device = ble_devices.upsert(
            user_id,
            req.name,
            req.address,
            req.characteristic,
            req.commands,
            req.risk,
            req.with_response,
            device_id=req.id,
            readings=req.readings,
        )
    except ValueError as exc:
        raise HTTPException(status_code=400, detail=str(exc)) from exc
    return asdict(device)


@router.delete("/ble/devices/{device_id}")
async def delete_ble_device(device_id: str, user_id: CurrentUser) -> dict:
    if not ble_devices.delete(user_id, device_id):
        raise HTTPException(status_code=404, detail="Device not found")
    return {"status": "deleted"}


@router.post("/ble/devices/{device_id}/send")
async def send_ble_device_command(device_id: str, req: BleCommandRequest, user_id: CurrentUser) -> dict:
    """The user's own button: always sent directly, whatever the device's risk."""
    device = ble_devices.find(user_id, device_id)
    if device is None:
        raise HTTPException(status_code=404, detail="Device not found")
    try:
        return {"result": await ble_devices.send_command(user_id, device, req.command, "user")}
    except ValueError as exc:
        raise HTTPException(status_code=400, detail=str(exc)) from exc
    except ble_devices.BleError as exc:
        raise HTTPException(status_code=502, detail=str(exc)) from exc


@router.get("/ble/devices/{device_id}/read")
async def read_ble_sensors(device_id: str, user_id: CurrentUser, reading: str | None = None) -> dict:
    """Read a saved device's sensor values (the user's own click)."""
    device = ble_devices.find(user_id, device_id)
    if device is None:
        raise HTTPException(status_code=404, detail="Device not found")
    try:
        results = await ble_devices.read_sensors(user_id, device, "user", only=reading)
    except ValueError as exc:
        raise HTTPException(status_code=400, detail=str(exc)) from exc
    except ble_devices.BleError as exc:
        raise HTTPException(status_code=502, detail=str(exc)) from exc
    return {"device": device.name, "readings": results, "text": ble_devices.format_readings(device.name, results)}


# --- Bluetooth Classic + Audio + File Transfer (see bluetooth_classic.py) ---


class _BtIdReq(BaseModel):
    id: str


class _BtAudioReq(BaseModel):
    target: str


class _BtFileReq(BaseModel):
    path: str


@router.get("/bluetooth/scan")
async def scan_bluetooth_devices(_user_id: CurrentUser) -> dict:
    """Discover paired & nearby Bluetooth Classic and BLE devices."""
    try:
        devs = await bluetooth_classic.scan_devices()
        return {"devices": [bluetooth_classic.to_dict(d) for d in devs]}
    except bluetooth_classic.BluetoothClassicError as exc:
        raise HTTPException(status_code=503, detail=str(exc)) from exc


@router.post("/bluetooth/pair")
async def pair_bluetooth_device(req: _BtIdReq, user_id: CurrentUser) -> dict:
    try:
        return await bluetooth_classic.pair_device(req.id, user_id, "user")
    except bluetooth_classic.BluetoothClassicError as exc:
        raise HTTPException(status_code=502, detail=str(exc)) from exc


@router.post("/bluetooth/unpair")
async def unpair_bluetooth_device(req: _BtIdReq, user_id: CurrentUser) -> dict:
    try:
        return await bluetooth_classic.unpair_device(req.id, user_id, "user")
    except bluetooth_classic.BluetoothClassicError as exc:
        raise HTTPException(status_code=502, detail=str(exc)) from exc


@router.get("/bluetooth/audio")
async def list_bluetooth_audio(_user_id: CurrentUser) -> dict:
    return {"outputs": await bluetooth_classic.list_audio_outputs()}


@router.post("/bluetooth/audio")
async def set_bluetooth_audio(req: _BtAudioReq, user_id: CurrentUser) -> dict:
    try:
        return await bluetooth_classic.set_default_audio_output(req.target, user_id, "user")
    except bluetooth_classic.BluetoothClassicError as exc:
        raise HTTPException(status_code=400, detail=str(exc)) from exc


@router.post("/bluetooth/send-file")
async def send_bluetooth_file(req: _BtFileReq, user_id: CurrentUser) -> dict:
    try:
        return {"result": await bluetooth_classic.send_file(req.path, user_id, "user")}
    except bluetooth_classic.BluetoothClassicError as exc:
        raise HTTPException(status_code=400, detail=str(exc)) from exc


@router.post("/bluetooth/receive-file")
async def receive_bluetooth_file(user_id: CurrentUser) -> dict:
    try:
        return {"result": await bluetooth_classic.receive_file(user_id, "user")}
    except bluetooth_classic.BluetoothClassicError as exc:
        raise HTTPException(status_code=503, detail=str(exc)) from exc
