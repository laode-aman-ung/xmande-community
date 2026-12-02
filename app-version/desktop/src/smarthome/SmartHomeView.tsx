import { useEffect, useState } from "react";
import {
  type SmartHomeConfigInfo,
  type SmartHomeEntity,
  callSmartHomeService,
  getSmartHomeConfig,
  listSmartHomeStates,
  probeMqttBroker,
  publishMqttMessage,
  saveSmartHomeConfig,
} from "../lib/api";

const DOMAINS = ["", "light", "switch", "climate", "fan", "lock", "sensor", "binary_sensor"];

import MqttDevicesPanel from "./MqttDevicesPanel";
import SerialDevicesPanel from "./SerialDevicesPanel";
import BleDevicesPanel from "./BleDevicesPanel";
import RobotsPanel from "./RobotsPanel";
import TvControls, { tvSummary } from "./TvControls";

export default function SmartHomeView() {
  const [config, setConfig] = useState<SmartHomeConfigInfo | null>(null);
  const [haUrl, setHaUrl] = useState("");
  const [haToken, setHaToken] = useState("");
  const [mqttHost, setMqttHost] = useState("");
  const [mqttPort, setMqttPort] = useState("1883");
  const [mqttUser, setMqttUser] = useState("");
  const [mqttPass, setMqttPass] = useState("");
  const [settingsOpen, setSettingsOpen] = useState(false);

  const [domainFilter, setDomainFilter] = useState("");
  const [search, setSearch] = useState("");
  const [entities, setEntities] = useState<SmartHomeEntity[]>([]);

  const [mqttTopic, setMqttTopic] = useState("");
  const [mqttPayload, setMqttPayload] = useState("");
  const [mqttRetain, setMqttRetain] = useState(false);

  const [busy, setBusy] = useState(false);
  const [status, setStatus] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  async function loadAll() {
    try {
      const cfg = await getSmartHomeConfig();
      setConfig(cfg);
      setHaUrl(cfg.ha_url);
      setMqttHost(cfg.mqtt_host);
      setMqttPort(String(cfg.mqtt_port || 1883));
      setMqttUser(cfg.mqtt_username);
      if (cfg.ha_configured) {
        setEntities(await listSmartHomeStates(domainFilter || undefined));
      } else {
        setSettingsOpen(true);
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    }
  }

  useEffect(() => {
    void loadAll();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  async function refreshEntities(nextDomain = domainFilter) {
    if (!config?.ha_configured) return;
    setBusy(true);
    setError(null);
    try {
      setEntities(await listSmartHomeStates(nextDomain || undefined));
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(false);
    }
  }

  async function handleSaveConfig() {
    setBusy(true);
    setError(null);
    setStatus(null);
    try {
      const saved = await saveSmartHomeConfig({
        ha_url: haUrl.trim(),
        ha_token: haToken.trim() ? haToken.trim() : null,
        mqtt_host: mqttHost.trim(),
        mqtt_port: Number(mqttPort) || 1883,
        mqtt_username: mqttUser.trim(),
        mqtt_password: mqttPass.trim() ? mqttPass.trim() : null,
      });
      setConfig(saved);
      setHaToken("");
      setMqttPass("");
      setStatus("Smart Home configuration saved.");
      setSettingsOpen(false);
      if (saved.ha_configured) {
        setEntities(await listSmartHomeStates(domainFilter || undefined));
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(false);
    }
  }

  async function handleToggle(entity: SmartHomeEntity, service: string) {
    setBusy(true);
    setError(null);
    try {
      await callSmartHomeService(entity.domain, service, entity.entity_id);
      await refreshEntities();
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(false);
    }
  }

  async function handleProbeMqtt() {
    setBusy(true);
    setError(null);
    setStatus(null);
    try {
      const res = await probeMqttBroker();
      setStatus(`MQTT terhubung ke ${res.broker} (${res.latency_s}s)`);
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(false);
    }
  }

  async function handlePublishMqtt() {
    if (!mqttTopic.trim()) return;
    setBusy(true);
    setError(null);
    setStatus(null);
    try {
      const res = await publishMqttMessage(mqttTopic.trim(), mqttPayload, mqttRetain);
      setStatus(`MQTT published: ${res.topic} -> ${res.payload}`);
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(false);
    }
  }

  const needle = search.trim().toLowerCase();
  const visibleEntities = needle
    ? entities.filter(
        (e) =>
          e.friendly_name.toLowerCase().includes(needle) ||
          e.entity_id.toLowerCase().includes(needle),
      )
    : entities;

  return (
    <div style={{ display: "flex", flexDirection: "column", gap: 14, height: "100%" }}>
      <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", flexShrink: 0 }}>
        <div style={{ display: "flex", gap: 10, alignItems: "center" }}>
          <strong>Smart Home</strong>
          <span style={{ fontSize: 12, color: config?.ha_configured ? "var(--x-success)" : "var(--x-text-2)" }}>
            HA: {config?.ha_configured ? "configured" : "not configured"}
          </span>
          <span style={{ fontSize: 12, color: config?.mqtt_configured ? "var(--x-success)" : "var(--x-text-2)" }}>
            MQTT: {config?.mqtt_configured ? `${config.mqtt_host}:${config.mqtt_port}` : "not configured"}
          </span>
        </div>
        <div style={{ display: "flex", gap: 8 }}>
          {config?.ha_configured && (
            <button onClick={() => void refreshEntities()} disabled={busy}>
              Refresh
            </button>
          )}
          <button onClick={() => setSettingsOpen((v) => !v)}>
            {settingsOpen ? "Close Settings" : "Settings"}
          </button>
        </div>
      </div>

      {error && <div style={{ color: "var(--x-danger)", fontSize: 13 }}>{error}</div>}
      {status && <div style={{ color: "var(--x-success)", fontSize: 13 }}>{status}</div>}

      {settingsOpen && (
        <div
          style={{
            padding: 12,
            borderRadius: 8,
            background: "var(--x-l1)",
            border: "1px solid var(--x-border-strong)",
            display: "grid",
            gridTemplateColumns: "1fr 1fr",
            gap: 12,
          }}
        >
          <div style={{ display: "flex", flexDirection: "column", gap: 6 }}>
            <strong style={{ fontSize: 13 }}>Home Assistant</strong>
            <input
              placeholder="URL (e.g. http://homeassistant.local:8123)"
              value={haUrl}
              onChange={(e) => setHaUrl(e.target.value)}
            />
            <input
              type="password"
              placeholder={config?.ha_configured ? "Long-Lived Token (saved — leave blank to keep)" : "Long-Lived Access Token"}
              value={haToken}
              onChange={(e) => setHaToken(e.target.value)}
            />
          </div>
          <div style={{ display: "flex", flexDirection: "column", gap: 6 }}>
            <strong style={{ fontSize: 13 }}>MQTT Broker (ESPHome / Tasmota / Zigbee2MQTT)</strong>
            <div style={{ display: "flex", gap: 6 }}>
              <input
                placeholder="Host / IP (e.g. 192.168.1.20)"
                value={mqttHost}
                onChange={(e) => setMqttHost(e.target.value)}
                style={{ flex: 1 }}
              />
              <input
                placeholder="Port"
                value={mqttPort}
                onChange={(e) => setMqttPort(e.target.value)}
                style={{ width: 64 }}
              />
            </div>
            <div style={{ display: "flex", gap: 6 }}>
              <input
                placeholder="Username (optional)"
                value={mqttUser}
                onChange={(e) => setMqttUser(e.target.value)}
                style={{ flex: 1 }}
              />
              <input
                type="password"
                placeholder={config?.mqtt_has_password ? "Password (saved)" : "Password (optional)"}
                value={mqttPass}
                onChange={(e) => setMqttPass(e.target.value)}
                style={{ flex: 1 }}
              />
            </div>
          </div>
          <div style={{ gridColumn: "1 / -1", display: "flex", gap: 8 }}>
            <button onClick={() => void handleSaveConfig()} disabled={busy}>
              Save Smart Home Settings
            </button>
          </div>
        </div>
      )}

      {config?.mqtt_configured && (
        <div
          style={{
            padding: 10,
            borderRadius: 8,
            background: "var(--x-l1)",
            border: "1px solid var(--x-border-strong)",
            display: "flex",
            gap: 8,
            alignItems: "center",
            flexWrap: "wrap",
          }}
        >
          <strong style={{ fontSize: 13 }}>MQTT Publish:</strong>
          <input
            placeholder="Topic (e.g. cmnd/lamp1/POWER)"
            value={mqttTopic}
            onChange={(e) => setMqttTopic(e.target.value)}
            style={{ flex: 1, minWidth: 160 }}
          />
          <input
            placeholder="Payload (e.g. ON)"
            value={mqttPayload}
            onChange={(e) => setMqttPayload(e.target.value)}
            style={{ width: 140 }}
          />
          <label style={{ display: "flex", alignItems: "center", gap: 4, fontSize: 12 }}>
            <input type="checkbox" checked={mqttRetain} onChange={(e) => setMqttRetain(e.target.checked)} />
            Retain
          </label>
          <button onClick={() => void handlePublishMqtt()} disabled={busy || !mqttTopic.trim()}>
            Publish
          </button>
          <button onClick={() => void handleProbeMqtt()} disabled={busy}>
            Test Broker
          </button>
        </div>
      )}

      {config?.mqtt_configured && <MqttDevicesPanel />}

      <SerialDevicesPanel />

      <BleDevicesPanel />

      <RobotsPanel />

      {config?.ha_configured && (
        <>
          <div style={{ display: "flex", gap: 8, alignItems: "center", flexShrink: 0 }}>
            <select
              value={domainFilter}
              onChange={(e) => {
                setDomainFilter(e.target.value);
                void refreshEntities(e.target.value);
              }}
            >
              {DOMAINS.map((d) => (
                <option key={d || "all"} value={d}>
                  {d ? d : "All domains"}
                </option>
              ))}
            </select>
            <input
              placeholder="Filter devices..."
              value={search}
              onChange={(e) => setSearch(e.target.value)}
              style={{ flex: 1 }}
            />
          </div>

          <div
            style={{
              flex: 1,
              overflow: "auto",
              display: "grid",
              gridTemplateColumns: "repeat(auto-fill, minmax(230px, 1fr))",
              gap: 10,
              alignContent: "start",
            }}
          >
            {visibleEntities.map((ent) => {
              const actionable = ["light", "switch", "fan", "climate", "lock", "cover"].includes(ent.domain);
              return (
                <div
                  key={ent.entity_id}
                  style={{
                    padding: 10,
                    borderRadius: 8,
                    background: "var(--x-l1)",
                    border: "1px solid var(--x-border-strong)",
                    display: "flex",
                    flexDirection: "column",
                    gap: 6,
                  }}
                >
                  <div style={{ fontWeight: 600, fontSize: 13 }}>{ent.friendly_name}</div>
                  <div style={{ fontSize: 11, color: "var(--x-muted)", fontFamily: "monospace" }}>{ent.entity_id}</div>
                  <div style={{ fontSize: 12, color: ent.state === "on" || ent.state === "unlocked" || ent.state === "playing" ? "var(--x-success)" : "var(--x-text)" }}>
                    State: <strong>{ent.domain === "media_player" ? tvSummary(ent) : ent.state}</strong>
                  </div>
                  {ent.domain === "media_player" && <TvControls tv={ent} onChanged={() => void refreshEntities()} />}
                  {actionable && (
                    <div style={{ display: "flex", gap: 6, marginTop: 2 }}>
                      {ent.domain === "lock" ? (
                        <>
                          <button onClick={() => void handleToggle(ent, "lock")} disabled={busy}>Lock</button>
                          <button onClick={() => void handleToggle(ent, "unlock")} disabled={busy}>Unlock</button>
                        </>
                      ) : (
                        <>
                          <button onClick={() => void handleToggle(ent, "turn_on")} disabled={busy}>On</button>
                          <button onClick={() => void handleToggle(ent, "turn_off")} disabled={busy}>Off</button>
                          <button onClick={() => void handleToggle(ent, "toggle")} disabled={busy}>Toggle</button>
                        </>
                      )}
                    </div>
                  )}
                </div>
              );
            })}
          </div>
        </>
      )}
    </div>
  );
}
