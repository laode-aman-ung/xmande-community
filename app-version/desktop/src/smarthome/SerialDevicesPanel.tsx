/**
 * Serial / USB devices in the Smart Home app: the COM ports found on this PC, and saved
 * boards (Arduino, ESP32, …) with named commands and a risk level. "Low" boards the
 * Assistant may drive by itself; "Ask first" boards always wait for the user's Allow click
 * when the Assistant asks. Buttons here are the user's own clicks and send directly.
 */
import { useEffect, useState } from "react";
import { type MqttRisk, formatCommands, parseCommands } from "../lib/mqttDevicesApi";
import {
  BAUD_RATES,
  type SerialDevice,
  type SerialPort,
  deleteSerialDevice,
  listSerialDevices,
  listSerialPorts,
  saveSerialDevice,
  sendSerialDeviceCommand,
} from "../lib/serialDevicesApi";

const panel = { padding: 10, borderRadius: 8, background: "var(--x-l1)", border: "1px solid var(--x-border-strong)" } as const;

interface Draft {
  id?: string;
  name: string;
  port: string;
  baud: number;
  commands: string;
  risk: MqttRisk;
  newline: boolean;
}

export default function SerialDevicesPanel() {
  const [ports, setPorts] = useState<SerialPort[] | null>(null);
  const [devices, setDevices] = useState<SerialDevice[]>([]);
  const [draft, setDraft] = useState<Draft | null>(null);
  const [message, setMessage] = useState<{ text: string; error?: boolean } | null>(null);

  const fail = (err: unknown) => setMessage({ text: err instanceof Error ? err.message : String(err), error: true });
  const refresh = () => {
    listSerialPorts().then(setPorts).catch(() => setPorts([]));
    listSerialDevices().then(setDevices).catch(fail);
  };

  useEffect(refresh, []);

  function startNew() {
    setDraft({ name: "", port: ports?.[0]?.port ?? "COM3", baud: 9600, commands: "led_on=LED ON, led_off=LED OFF", risk: "ask", newline: true });
  }

  async function save() {
    if (!draft) return;
    try {
      await saveSerialDevice({
        id: draft.id,
        name: draft.name,
        port: draft.port,
        baud_rate: draft.baud,
        commands: parseCommands(draft.commands),
        risk: draft.risk,
        newline: draft.newline,
      });
      setDraft(null);
      setMessage({ text: `Saved ${draft.name}.` });
      refresh();
    } catch (err) {
      fail(err);
    }
  }

  async function send(device: SerialDevice, command: string) {
    try {
      setMessage({ text: await sendSerialDeviceCommand(device.id, command) });
    } catch (err) {
      fail(err);
    }
  }

  async function remove(device: SerialDevice) {
    try {
      await deleteSerialDevice(device.id);
      refresh();
    } catch (err) {
      fail(err);
    }
  }

  const portNames = new Set((ports ?? []).map((p) => p.port));

  return (
    <div style={{ ...panel, display: "flex", flexDirection: "column", gap: 8 }}>
      <div style={{ display: "flex", alignItems: "center", gap: 8 }}>
        <strong style={{ fontSize: 13, flex: 1 }}>Serial / USB devices</strong>
        <button onClick={refresh}>Rescan ports</button>
        {!draft && <button onClick={startNew}>Add device</button>}
      </div>
      <div style={{ fontSize: 12, color: "var(--x-text-2)" }}>
        {ports === null
          ? "Looking for COM ports…"
          : ports.length === 0
            ? "No COM ports found. Plug in your board (and install its USB driver), then Rescan."
            : `Ports: ${ports.map((p) => p.description || p.port).join(" · ")}`}
      </div>

      {draft && (
        <div style={{ display: "grid", gridTemplateColumns: "1fr 1fr 1fr", gap: 6 }}>
          <input placeholder="Name (e.g. Arduino LED)" value={draft.name} onChange={(e) => setDraft({ ...draft, name: e.target.value })} />
          <input
            list="xone-serial-ports"
            placeholder="Port (e.g. COM3)"
            value={draft.port}
            onChange={(e) => setDraft({ ...draft, port: e.target.value })}
          />
          <datalist id="xone-serial-ports">
            {(ports ?? []).map((p) => (
              <option key={p.port} value={p.port}>
                {p.description}
              </option>
            ))}
          </datalist>
          <select value={draft.baud} onChange={(e) => setDraft({ ...draft, baud: Number(e.target.value) })}>
            {BAUD_RATES.map((b) => (
              <option key={b} value={b}>
                {b} baud
              </option>
            ))}
          </select>
          <input
            style={{ gridColumn: "1 / -1" }}
            placeholder="Commands: name=text to send, e.g. led_on=LED ON, led_off=LED OFF"
            value={draft.commands}
            onChange={(e) => setDraft({ ...draft, commands: e.target.value })}
          />
          <select style={{ gridColumn: "1 / 3" }} value={draft.risk} onChange={(e) => setDraft({ ...draft, risk: e.target.value as MqttRisk })}>
            <option value="ask">Ask first — the Assistant needs your Allow click (motors, relays, pumps)</option>
            <option value="low">Low — the Assistant may send it by itself (LEDs, displays)</option>
          </select>
          <label style={{ display: "flex", alignItems: "center", gap: 6, fontSize: 12 }}>
            <input type="checkbox" checked={draft.newline} onChange={(e) => setDraft({ ...draft, newline: e.target.checked })} />
            End with newline
          </label>
          <div style={{ gridColumn: "1 / -1", display: "flex", gap: 8 }}>
            <button onClick={() => void save()} disabled={!draft.name.trim() || !draft.port.trim()}>
              Save device
            </button>
            <button onClick={() => setDraft(null)}>Cancel</button>
          </div>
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
            <div style={{ fontSize: 11, color: portNames.has(d.port) ? "var(--x-muted)" : "var(--x-warn)", fontFamily: "monospace" }}>
              {d.port} · {d.baud_rate} baud{ports && !portNames.has(d.port) ? " · not plugged in" : ""}
            </div>
          </div>
          {Object.keys(d.commands).map((c) => (
            <button key={c} onClick={() => void send(d, c)} title={`Send "${d.commands[c]}" to ${d.port}`}>
              {c}
            </button>
          ))}
          <button
            onClick={() =>
              setDraft({ id: d.id, name: d.name, port: d.port, baud: d.baud_rate, commands: formatCommands(d.commands), risk: d.risk, newline: d.newline })
            }
          >
            Edit
          </button>
          <button onClick={() => void remove(d)} style={{ color: "var(--x-danger)" }}>
            Delete
          </button>
        </div>
      ))}

      {message && <div style={{ fontSize: 12, color: message.error ? "var(--x-danger)" : "var(--x-success)", whiteSpace: "pre-wrap" }}>{message.text}</div>}
    </div>
  );
}
