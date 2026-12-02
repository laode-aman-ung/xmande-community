/**
 * Bluetooth LE devices in the Smart Home app: scan what's nearby, save a device (address,
 * the characteristic its commands are written to, named commands, risk), and send its
 * commands. Payloads are text, or bytes as "hex:A00101A2". "Low" devices the Assistant may
 * drive by itself; "Ask first" devices always wait for the user's Allow click.
 */
import { useEffect, useState } from "react";
import {
  type BleDevice,
  type BleNearby,
  READING_PRESETS,
  deleteBleDevice,
  formatReadings,
  listBleDevices,
  parseReadings,
  readBleSensors,
  saveBleDevice,
  scanBle,
  sendBleDeviceCommand,
} from "../lib/bleApi";
import { type MqttRisk, formatCommands, parseCommands } from "../lib/mqttDevicesApi";

const panel = { padding: 10, borderRadius: 8, background: "var(--x-l1)", border: "1px solid var(--x-border-strong)" } as const;

interface Draft {
  id?: string;
  name: string;
  address: string;
  characteristic: string;
  commands: string;
  readings: string;
  risk: MqttRisk;
  withResponse: boolean;
}

export default function BleDevicesPanel() {
  const [devices, setDevices] = useState<BleDevice[]>([]);
  const [nearby, setNearby] = useState<BleNearby[] | null>(null);
  const [scanning, setScanning] = useState(false);
  const [draft, setDraft] = useState<Draft | null>(null);
  const [message, setMessage] = useState<{ text: string; error?: boolean } | null>(null);

  const fail = (err: unknown) => setMessage({ text: err instanceof Error ? err.message : String(err), error: true });
  const refresh = () => {
    listBleDevices().then(setDevices).catch(fail);
  };
  useEffect(refresh, []);

  async function scan() {
    setScanning(true);
    setMessage(null);
    try {
      setNearby(await scanBle());
    } catch (err) {
      fail(err);
    } finally {
      setScanning(false);
    }
  }

  function startNew(from?: BleNearby) {
    setDraft({ name: from?.name ?? "", address: from?.address ?? "", characteristic: "", commands: "on=ON, off=OFF", readings: "", risk: "ask", withResponse: true });
  }

  async function save() {
    if (!draft) return;
    try {
      await saveBleDevice({
        id: draft.id,
        name: draft.name,
        address: draft.address,
        characteristic: draft.characteristic,
        // No command characteristic = a pure sensor: the placeholder commands are ignored.
        commands: draft.characteristic.trim() ? parseCommands(draft.commands) : {},
        readings: parseReadings(draft.readings),
        risk: draft.risk,
        with_response: draft.withResponse,
      });
      setDraft(null);
      setMessage({ text: `Saved ${draft.name}.` });
      refresh();
    } catch (err) {
      fail(err);
    }
  }

  async function read(d: BleDevice) {
    setMessage({ text: `Reading ${d.name}…` });
    try {
      setMessage({ text: (await readBleSensors(d.id)).text });
    } catch (err) {
      fail(err);
    }
  }

  async function send(d: BleDevice, command: string) {
    try {
      setMessage({ text: await sendBleDeviceCommand(d.id, command) });
    } catch (err) {
      fail(err);
    }
  }

  return (
    <div style={{ ...panel, display: "flex", flexDirection: "column", gap: 8 }}>
      <div style={{ display: "flex", alignItems: "center", gap: 8 }}>
        <strong style={{ fontSize: 13, flex: 1 }}>Bluetooth LE devices</strong>
        <button onClick={() => void scan()} disabled={scanning}>
          {scanning ? "Scanning…" : "Scan nearby"}
        </button>
        {!draft && <button onClick={() => startNew()}>Add device</button>}
      </div>

      {nearby && (
        <div style={{ display: "flex", flexWrap: "wrap", gap: 6, fontSize: 12 }}>
          {nearby.length === 0 ? (
            <span style={{ color: "var(--x-text-2)" }}>Nothing found nearby. Make sure the device is on and close by.</span>
          ) : (
            nearby.slice(0, 12).map((n) => (
              <button key={n.address} onClick={() => startNew(n)} title={`${n.address} · ${n.rssi ?? "?"} dBm — click to add`}>
                {n.name || n.address}
              </button>
            ))
          )}
        </div>
      )}

      {draft && (
        <div style={{ display: "grid", gridTemplateColumns: "1fr 1fr 1fr", gap: 6 }}>
          <input placeholder="Name (e.g. Desk bulb)" value={draft.name} onChange={(e) => setDraft({ ...draft, name: e.target.value })} />
          <input placeholder="Address (AA:BB:CC:DD:EE:FF)" value={draft.address} onChange={(e) => setDraft({ ...draft, address: e.target.value })} />
          <input placeholder="Command characteristic (e.g. ffe1)" value={draft.characteristic} onChange={(e) => setDraft({ ...draft, characteristic: e.target.value })} />
          <input
            style={{ gridColumn: "1 / -1" }}
            placeholder="Commands (optional for sensors): name=text or name=hex:BYTES, e.g. on=hex:CC2333"
            value={draft.commands}
            onChange={(e) => setDraft({ ...draft, commands: e.target.value })}
          />
          <div style={{ gridColumn: "1 / -1", display: "flex", gap: 6, alignItems: "center" }}>
            <input
              style={{ flex: 1 }}
              placeholder="Sensor readings: name=uuid format xSCALE unit [notify], e.g. temperature=2a6e int16le x0.01 °C"
              value={draft.readings}
              onChange={(e) => setDraft({ ...draft, readings: e.target.value })}
            />
            {READING_PRESETS.map((p) => (
              <button
                key={p.label}
                type="button"
                title={p.text}
                onClick={() => setDraft({ ...draft, readings: draft.readings.trim() ? `${draft.readings.trim()}, ${p.text}` : p.text })}
              >
                + {p.label}
              </button>
            ))}
          </div>
          <select style={{ gridColumn: "1 / 3" }} value={draft.risk} onChange={(e) => setDraft({ ...draft, risk: e.target.value as MqttRisk })}>
            <option value="ask">Ask first — the Assistant needs your Allow click (locks, motors)</option>
            <option value="low">Low — the Assistant may switch it by itself (bulbs, LED strips)</option>
          </select>
          <label style={{ display: "flex", alignItems: "center", gap: 6, fontSize: 12 }}>
            <input type="checkbox" checked={draft.withResponse} onChange={(e) => setDraft({ ...draft, withResponse: e.target.checked })} />
            Wait for acknowledgement
          </label>
          <div style={{ gridColumn: "1 / -1", display: "flex", gap: 8 }}>
            <button onClick={() => void save()} disabled={!draft.name.trim() || !draft.address.trim()}>
              Save device
            </button>
            <button onClick={() => setDraft(null)}>Cancel</button>
          </div>
        </div>
      )}

      {devices.length === 0 && !draft && (
        <div style={{ fontSize: 12, color: "var(--x-text-2)" }}>
          For Bluetooth LE gadgets (bulbs, LED strips, locks). Classic Bluetooth serial boards (HC-05) pair in Windows and
          show up under Serial / USB instead.
        </div>
      )}

      {devices.map((d) => (
        <div key={d.id} style={{ display: "flex", alignItems: "center", gap: 8, flexWrap: "wrap", borderTop: "1px solid var(--x-border)", paddingTop: 6 }}>
          <div style={{ minWidth: 160, flex: 1 }}>
            <div style={{ fontSize: 13, fontWeight: 600 }}>
              {d.name}{" "}
              <span style={{ fontSize: 11, fontWeight: 400, color: d.risk === "low" ? "var(--x-success)" : "var(--x-warn)" }}>
                {d.risk === "low" ? "Low risk" : "Ask first"}
              </span>
            </div>
            <div style={{ fontSize: 11, color: "var(--x-muted)", fontFamily: "monospace" }}>
              {d.address}
              {d.characteristic ? ` · ${d.characteristic}` : ""}
              {d.readings?.length ? ` · reads ${d.readings.map((r) => r.name).join(", ")}` : ""}
            </div>
          </div>
          {d.readings?.length > 0 && <button onClick={() => void read(d)}>📈 Read</button>}
          {Object.keys(d.commands).map((c) => (
            <button key={c} onClick={() => void send(d, c)}>
              {c}
            </button>
          ))}
          <button
            onClick={() =>
              setDraft({
                id: d.id,
                name: d.name,
                address: d.address,
                characteristic: d.characteristic,
                commands: formatCommands(d.commands),
                readings: formatReadings(d.readings ?? []),
                risk: d.risk,
                withResponse: d.with_response,
              })
            }
          >
            Edit
          </button>
          <button onClick={() => void deleteBleDevice(d.id).then(refresh).catch(fail)} style={{ color: "var(--x-danger)" }}>
            Delete
          </button>
        </div>
      ))}

      {message && <div style={{ fontSize: 12, color: message.error ? "var(--x-danger)" : "var(--x-success)" }}>{message.text}</div>}
    </div>
  );
}
