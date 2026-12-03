"""FastAPI routes for Smart Home actuators (Home Assistant + MQTT), for the signed-in XMANDE user.

Service calls and publishes here are the user's own clicks (the Smart Home app, or a
confirmation card the Assistant staged), so they're logged with source "user".
"""

from __future__ import annotations

from dataclasses import asdict
from typing import Any

from fastapi import APIRouter, HTTPException, Query
from pydantic import BaseModel

from . import actuator_log, experience, mqtt_devices, smarthome
from .identity import CurrentUser

router = APIRouter(prefix="/smarthome", tags=["smarthome"])


class SmartHomeConfigRequest(BaseModel):
    ha_url: str = ""
    ha_token: str | None = None
    mqtt_host: str = ""
    mqtt_port: int = 1883
    mqtt_username: str = ""
    mqtt_password: str | None = None


class HaServiceRequest(BaseModel):
    domain: str
    service: str
    entity_id: str | None = None
    data: dict[str, Any] = {}


class MqttPublishRequest(BaseModel):
    topic: str
    payload: str
    retain: bool = False


@router.get("/config")
async def get_config(user_id: CurrentUser) -> dict:
    return smarthome.public_config(user_id)


@router.post("/config")
async def update_config(req: SmartHomeConfigRequest, user_id: CurrentUser) -> dict:
    return smarthome.save_config(
        user_id,
        ha_url=req.ha_url,
        ha_token=req.ha_token,
        mqtt_host=req.mqtt_host,
        mqtt_port=req.mqtt_port,
        mqtt_username=req.mqtt_username,
        mqtt_password=req.mqtt_password,
    )


@router.get("/ha/states")
async def list_ha_states(user_id: CurrentUser, domain: str | None = Query(default=None)) -> dict:
    try:
        states = await smarthome.ha_list_states(user_id, domain=domain)
        return {"entities": experience.rank_items("smarthome", states, "entity_id")}
    except Exception as exc:  # noqa: BLE001
        raise HTTPException(status_code=502, detail=str(exc)) from exc


@router.post("/ha/service")
async def call_ha_service(req: HaServiceRequest, user_id: CurrentUser) -> dict:
    target = req.entity_id or f"{req.domain}.{req.service}"
    action = f"{req.domain}.{req.service}"
    value = {"entity_id": req.entity_id, **req.data}
    try:
        updated = await smarthome.ha_call_service(
            user_id,
            domain=req.domain,
            service=req.service,
            entity_id=req.entity_id,
            data=req.data,
        )
    except Exception as exc:  # noqa: BLE001
        experience.record_outcome("smarthome", target, label=target, success=False, context=action)
        actuator_log.record(user_id, "home_assistant", action, value, "user", False, str(exc))
        raise HTTPException(status_code=502, detail=str(exc)) from exc
    experience.record_outcome("smarthome", target, label=target, success=True, context=action)
    actuator_log.record(user_id, "home_assistant", action, value, "user", True, f"Done: {action} on {target}")
    return {"ok": True, "updated": updated}


@router.post("/mqtt/probe")
async def probe_mqtt(user_id: CurrentUser) -> dict:
    try:
        return await smarthome.mqtt_probe(user_id)
    except Exception as exc:  # noqa: BLE001
        raise HTTPException(status_code=502, detail=str(exc)) from exc


@router.post("/mqtt/publish")
async def publish_mqtt(req: MqttPublishRequest, user_id: CurrentUser) -> dict:
    try:
        res = await smarthome.mqtt_publish(user_id, req.topic, req.payload, retain=req.retain)
    except Exception as exc:  # noqa: BLE001
        experience.record_outcome("mqtt", req.topic, label=req.topic, success=False, context=req.payload)
        actuator_log.record(user_id, "mqtt", "publish", {"topic": req.topic, "payload": req.payload}, "user", False, str(exc))
        raise HTTPException(status_code=502, detail=str(exc)) from exc
    experience.record_outcome("mqtt", req.topic, label=req.topic, success=True, context=req.payload)
    actuator_log.record(user_id, "mqtt", "publish", {"topic": req.topic, "payload": req.payload}, "user", True, f"Published {req.payload} to {req.topic}")
    return res


# --- Saved MQTT devices (see mqtt_devices.py) ---


class MqttDeviceRequest(BaseModel):
    id: str | None = None
    name: str
    topic: str
    commands: dict[str, str]
    risk: str = "ask"
    retain: bool = False


class MqttDeviceCommandRequest(BaseModel):
    command: str


@router.get("/mqtt/devices")
async def list_mqtt_devices(user_id: CurrentUser) -> list[dict]:
    return [asdict(d) for d in mqtt_devices.list_devices(user_id)]


@router.post("/mqtt/devices")
async def save_mqtt_device(req: MqttDeviceRequest, user_id: CurrentUser) -> dict:
    try:
        device = mqtt_devices.upsert(user_id, req.name, req.topic, req.commands, req.risk, req.retain, device_id=req.id)
    except ValueError as exc:
        raise HTTPException(status_code=400, detail=str(exc)) from exc
    return asdict(device)


@router.delete("/mqtt/devices/{device_id}")
async def delete_mqtt_device(device_id: str, user_id: CurrentUser) -> dict:
    if not mqtt_devices.delete(user_id, device_id):
        raise HTTPException(status_code=404, detail="Device not found")
    return {"status": "deleted"}


@router.post("/mqtt/devices/{device_id}/send")
async def send_mqtt_device_command(device_id: str, req: MqttDeviceCommandRequest, user_id: CurrentUser) -> dict:
    """The user's own button: always sent directly, whatever the device's risk."""
    device = mqtt_devices.find(user_id, device_id)
    if device is None:
        raise HTTPException(status_code=404, detail="Device not found")
    try:
        return {"result": await mqtt_devices.send_command(user_id, device, req.command, "user")}
    except ValueError as exc:
        raise HTTPException(status_code=400, detail=str(exc)) from exc
    except Exception as exc:  # noqa: BLE001
        raise HTTPException(status_code=502, detail=str(exc)) from exc

