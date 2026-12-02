/**
 * Saved MQTT devices in the Smart Home app: add or edit a device (name, command topic,
 * named commands, risk), and send its commands. "Low" devices the Assistant may switch by
 * itself; "Ask first" devices always wait for the user's Allow click when the Assistant
 * asks. Buttons here are the user's own clicks and send directly.
 */
import { useEffect, useState } from "react";
import {
  type MqttDevice,
  type MqttRisk,
  deleteMqttDevice,
  formatCommands,
  listMqttDevices,
  parseCommands,
  saveMqttDevice,
  sendMqttDeviceCommand,
} from "../lib/mqttDevicesApi";

const panel = { padding: 10, borderRadius: 8, background: "var(--x-l1)", border: "1px solid var(--x-border-strong)" } as const;

interface Draft {
  id?: string;
  name: string;
  topic: string;
  commands: string;
  risk: MqttRisk;
  retain: boolean;
}

const EMPTY: Draft = { name: "", topic: "", commands: "on=ON, off=OFF", risk: "ask", retain: false };

export default function MqttDevicesPanel() {
  const [devices, setDevices] = useState<MqttDevice[]>([]);
  const [draft, setDraft] = useState<Draft | null>(null);
  const [message, setMessage] = useState<{ text: string; error?: boolean } | null>(null);

  const refresh = () =>
    listMqttDevices()
      .then(setDevices)
      .catch((err) => setMessage({ text: err instanceof Error ? err.message : String(err), error: true }));

  useEffect(() => {
    void refresh();
  }, []);

  async function save() {
    if (!draft) return;
    try {
      await saveMqttDevice({
        id: draft.id,
        name: draft.name,
        topic: draft.topic,
        commands: parseCommands(draft.commands),
        risk: draft.risk,
        retain: draft.retain,
      });
      setDraft(null);
      setMessage({ text: `Saved ${draft.name}.` });
      await refresh();
    } catch (err) {
      setMessage({ text: err instanceof Error ? err.message : String(err), error: true });
    }
  }

  async function send(device: MqttDevice, command: string) {
    try {
      setMessage({ text: await sendMqttDeviceCommand(device.id, command) });
    } catch (err) {
      setMessage({ text: err instanceof Error ? err.message : String(err), error: true });
    }
  }

  async function remove(device: MqttDevice) {
    try {
      await deleteMqttDevice(device.id);
      await refresh();
    } catch (err) {
      setMessage({ text: err instanceof Error ? err.message : String(err), error: true });
    }
  }

  return (
    <div style={{ ...panel, display: "flex", flexDirection: "column", gap: 8 }}>
      <div style={{ display: "flex", alignItems: "center", gap: 8 }}>
        <strong style={{ fontSize: 13, flex: 1 }}>MQTT devices</strong>
        {!draft && <button onClick={() => setDraft({ ...EMPTY })}>Add device</button>}
      </div>

      {draft && (
        <div style={{ display: "grid", gridTemplateColumns: "1fr 1fr", gap: 6 }}>
          <input placeholder="Name (e.g. Desk lamp)" value={draft.name} onChange={(e) => setDraft({ ...draft, name: e.target.value })} />
          <input placeholder="Command topic (e.g. cmnd/desklamp/POWER)" value={draft.topic} onChange={(e) => setDraft({ ...draft, topic: e.target.value })} />
          <input
            style={{ gridColumn: "1 / -1" }}
            placeholder="Commands: name=payload, e.g. on=ON, off=OFF, toggle=TOGGLE"
            value={draft.commands}
            onChange={(e) => setDraft({ ...draft, commands: e.target.value })}
          />
          <select value={draft.risk} onChange={(e) => setDraft({ ...draft, risk: e.target.value as MqttRisk })}>
            <option value="ask">Ask first — the Assistant needs your Allow click (pumps, locks, heaters)</option>
            <option value="low">Low — the Assistant may switch it by itself (lamps, fans)</option>
          </select>
          <label style={{ display: "flex", alignItems: "center", gap: 6, fontSize: 12 }}>
            <input type="checkbox" checked={draft.retain} onChange={(e) => setDraft({ ...draft, retain: e.target.checked })} />
            Retain messages
          </label>
          <div style={{ gridColumn: "1 / -1", display: "flex", gap: 8 }}>
            <button onClick={() => void save()} disabled={!draft.name.trim() || !draft.topic.trim()}>
              Save device
            </button>
            <button onClick={() => setDraft(null)}>Cancel</button>
          </div>
        </div>
      )}

      {devices.length === 0 && !draft && (
        <div style={{ fontSize: 12, color: "var(--x-text-2)" }}>
          No devices yet. Save your Tasmota, ESPHome or other MQTT devices here so you and the Assistant can switch them
          by name.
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
            <div style={{ fontSize: 11, color: "var(--x-muted)", fontFamily: "monospace" }}>{d.topic}</div>
          </div>
          {Object.keys(d.commands).map((c) => (
            <button key={c} onClick={() => void send(d, c)} title={`Publish "${d.commands[c]}" to ${d.topic}`}>
              {c}
            </button>
          ))}
          <button
            onClick={() =>
              setDraft({ id: d.id, name: d.name, topic: d.topic, commands: formatCommands(d.commands), risk: d.risk, retain: d.retain })
            }
          >
            Edit
          </button>
          <button onClick={() => void remove(d)} style={{ color: "var(--x-danger)" }}>
            Delete
          </button>
        </div>
      ))}

      {message && <div style={{ fontSize: 12, color: message.error ? "var(--x-danger)" : "var(--x-success)" }}>{message.text}</div>}
    </div>
  );
}
