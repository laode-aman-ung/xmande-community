"""Real connected cars, per XMANDE user, through Home Assistant.

Home Assistant has integrations for most car brands (Tesla Fleet, BMW Connected Drive,
Hyundai/Kia, Mercedes, Volkswagen, Renault, Toyota…). Once the user's car is in Home
Assistant, XMANDE groups its entities (lock, climate, battery, range, location, charging,
horn) into a car, reads its status and runs a short list of remote actions.

Nothing here drives a car. Risk, for the Assistant:

- low (direct): lock, climate on/off, start/stop charging, refresh;
- ask (the user's Allow click every time): unlock, open the trunk/frunk, honk, flash.

The user's own buttons in XMANDE run directly (after an inline confirm in the UI for "ask").
"""

from __future__ import annotations

import json
import re
import threading
from dataclasses import asdict, dataclass, field
from pathlib import Path
from typing import Any

from . import actuator_log, smarthome
from .named_commands import check_name, find_by_ref, slug
from .paths import data_dir, user_scope

_lock = threading.Lock()
_ENTITY = re.compile(r"^[a-z_]+\.[a-z0-9_]+$")
CAR_DOMAINS = ("lock", "climate", "device_tracker", "sensor", "binary_sensor", "switch", "button", "cover", "number")
MAX_ENTITIES = 80

LOW_ACTIONS = ("lock", "climate_on", "climate_off", "start_charging", "stop_charging", "refresh")
ASK_ACTIONS = ("unlock", "open_trunk", "open_frunk", "honk", "flash")
ACTIONS = LOW_ACTIONS + ASK_ACTIONS

# Which entity each action uses: (domain, words one of which the entity id must contain, service).
_ACTION_MAP: dict[str, tuple[str, tuple[str, ...], str]] = {
    "lock": ("lock", (), "lock"),
    "unlock": ("lock", (), "unlock"),
    "climate_on": ("climate", (), "turn_on"),
    "climate_off": ("climate", (), "turn_off"),
    "start_charging": ("switch", ("charg",), "turn_on"),
    "stop_charging": ("switch", ("charg",), "turn_off"),
    "honk": ("button", ("horn", "honk"), "press"),
    "flash": ("button", ("flash", "light"), "press"),
    "open_trunk": ("cover", ("trunk", "boot", "tailgate", "rear"), "open_cover"),
    "open_frunk": ("cover", ("frunk", "front"), "open_cover"),
    "refresh": ("button", ("refresh", "wake", "update"), "press"),
}


def risk_of(action: str) -> str:
    return "low" if action in LOW_ACTIONS else "ask"


@dataclass
class Car:
    id: str
    name: str
    entities: list[str] = field(default_factory=list)


def _file(user_id: int | None) -> Path:
    return data_dir() / f"cars_{user_scope(user_id)}.json"


def _load(user_id: int | None) -> list[Car]:
    path = _file(user_id)
    try:
        raw = json.loads(path.read_text(encoding="utf-8")) if path.is_file() else []
        return [Car(**item) for item in raw]
    except (ValueError, TypeError):
        return []


def _save(user_id: int | None, cars: list[Car]) -> None:
    path = _file(user_id)
    tmp = path.with_suffix(".tmp")
    tmp.write_text(json.dumps([asdict(c) for c in cars], ensure_ascii=False, indent=1), encoding="utf-8")
    tmp.replace(path)


def list_cars(user_id: int | None) -> list[Car]:
    with _lock:
        return sorted(_load(user_id), key=lambda c: c.name.lower())


def find(user_id: int | None, ref: str) -> Car | None:
    return find_by_ref(list_cars(user_id), ref)


def upsert(user_id: int | None, name: str, entities: list[str], car_id: str | None = None) -> Car:
    name = check_name(name)
    clean = sorted({str(e).strip().lower() for e in entities or []})
    bad = [e for e in clean if not _ENTITY.match(e) or e.split(".")[0] not in CAR_DOMAINS]
    if bad:
        raise ValueError(f"Not a car entity: {', '.join(bad[:5])}.")
    if not clean or len(clean) > MAX_ENTITIES:
        raise ValueError(f"Pick 1-{MAX_ENTITIES} of the car's entities.")
    cid = slug(car_id or "") or slug(name) or "car"
    car = Car(cid, name, clean)
    with _lock:
        _save(user_id, [c for c in _load(user_id) if c.id != cid] + [car])
    return car


def delete(user_id: int | None, car_id: str) -> bool:
    with _lock:
        cars = _load(user_id)
        remaining = [c for c in cars if c.id != car_id]
        if len(remaining) == len(cars):
            return False
        _save(user_id, remaining)
        return True


# --- Finding a car in Home Assistant ---

_SUFFIXES = re.compile(
    r"_(location|position|tracker|lock|locks|door_lock|doors|charge_port.*|charger.*|charging.*|climate|battery.*|range.*|odometer)$"
)


def _base(object_id: str) -> str:
    """"model_y_location" -> "model_y": what a car's entity ids usually start with."""
    return _SUFFIXES.sub("", object_id)


async def candidates(user_id: int | None) -> list[dict[str, Any]]:
    """Likely cars in Home Assistant: one per car-like tracker or lock, with the entities that
    share its name prefix (pre-ticked in the setup screen)."""
    states = await smarthome.ha_list_states(user_id)
    useful = [s for s in states if s["domain"] in CAR_DOMAINS]
    seeds = [s for s in useful if s["domain"] in ("device_tracker", "lock")]
    out: dict[str, dict[str, Any]] = {}
    for seed in seeds:
        base = _base(seed["entity_id"].split(".", 1)[1])
        if len(base) < 3 or base in out:
            continue
        members = [s for s in useful if s["entity_id"].split(".", 1)[1].startswith(base + "_") or s["entity_id"].split(".", 1)[1] == base]
        if len(members) < 2:  # a lone door lock or phone tracker isn't a car
            continue
        out[base] = {
            "prefix": base,
            "name": base.replace("_", " ").title(),
            "entities": [{"entity_id": s["entity_id"], "name": s["friendly_name"]} for s in members][:MAX_ENTITIES],
        }
    return sorted(out.values(), key=lambda c: -len(c["entities"]))


# --- Status and actions ---

def _pick(entities: list[str], domain: str, words: tuple[str, ...]) -> str | None:
    found = [e for e in entities if e.startswith(domain + ".") and (not words or any(w in e for w in words))]
    if domain == "lock":
        found.sort(key=lambda e: "charg" in e)  # the door lock, not the charge-port lock
    return found[0] if found else None


def available_actions(car: Car) -> list[str]:
    return [a for a, (domain, words, _) in _ACTION_MAP.items() if _pick(car.entities, domain, words)]


async def status(user_id: int | None, car: Car) -> dict[str, Any]:
    states = {s["entity_id"]: s for s in await smarthome.ha_list_states(user_id)}
    items = []
    for eid in car.entities:
        s = states.get(eid)
        if not s:
            continue
        attrs = s.get("attributes") or {}
        item: dict[str, Any] = {"entity_id": eid, "name": s["friendly_name"], "state": s["state"], "unit": attrs.get("unit_of_measurement", "")}
        if eid.startswith("device_tracker.") and attrs.get("latitude") is not None:
            item["location"] = {"latitude": attrs.get("latitude"), "longitude": attrs.get("longitude")}
        items.append(item)
    return {"car": car.name, "values": items, "actions": available_actions(car)}


def format_status(st: dict[str, Any]) -> str:
    parts = []
    for v in st["values"]:
        if v["entity_id"].startswith(("button.", "number.")):
            continue
        text = f"{v['name']}: {v['state']}{(' ' + v['unit']) if v['unit'] else ''}"
        if v.get("location"):
            text += f" ({v['location']['latitude']}, {v['location']['longitude']})"
        parts.append(text)
    return f"{st['car']} — " + ("; ".join(parts) if parts else "no readings")


async def run_action(user_id: int, car: Car, action: str, source: actuator_log.Source) -> str:
    action = slug(action).replace("-", "_")
    if action not in _ACTION_MAP:
        raise ValueError(f"Unknown car action '{action}'. Car actions: {', '.join(ACTIONS)}.")
    domain, words, service = _ACTION_MAP[action]
    entity = _pick(car.entities, domain, words)
    if entity is None:
        raise ValueError(f"{car.name} can't '{action}' through Home Assistant. It can: {', '.join(available_actions(car)) or 'nothing yet'}.")
    value = {"car": car.id, "action": action, "entity_id": entity}
    try:
        await smarthome.ha_call_service(user_id, domain, service, entity)
    except Exception as exc:  # noqa: BLE001
        actuator_log.record(user_id, "car", action, value, source, False, str(exc))
        raise
    text = f"{car.name}: {action.replace('_', ' ')} sent."
    actuator_log.record(user_id, "car", action, value, source, True, text)
    return text
