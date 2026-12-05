/**
 * Actuators: overview of connected devices the Assistant can control for you.
 * Adding new devices goes through the "+ Connect a device" wizard.
 */
import { type CSSProperties, useCallback, useEffect, useState } from "react";
import { type PcInfo, pcInfo } from "../lib/actuatorsApi";
import {
  type DevicePrinterInfo,
  type DeviceScannerInfo,
  type LocalWorkerStatus,
  type MobilePairingInfo,
  type WorkstationInfo,
  getLocalWorkerStatus,
  getMobilePairingStatus,
  getSmartHomeConfig,
  listDevicePrinters,
  listDeviceScanners,
  listSmartHomeStates,
  listWorkstations,
  pairAdbMobile,
  startMobilePairing,
  stopMobilePairing,
} from "../lib/api";
import { type AndroidPhone, androidPhones } from "../lib/androidApi";
import { type BluetoothDeviceInfo, listBleDevices, scanBluetoothDevices } from "../lib/bleApi";
import { type Boat, listBoats } from "../lib/boatsApi";
import { type Car, listCars } from "../lib/carsApi";
import { type CastDevice, castStatus, listCastDevices } from "../lib/castApi";
import { type Drone, listDrones } from "../lib/dronesApi";
import { listMqttDevices } from "../lib/mqttDevicesApi";
import { type Robot, listRobots } from "../lib/robotsApi";
import { type SerialDevice, listSerialDevices, listSerialPorts } from "../lib/serialDevicesApi";
import ConnectDeviceWizard from "./ConnectDeviceWizard";
import type { ConnectorApp } from "./ConnectorsMenu";
import { PopupHeader, PopupPanel, PopupSection, SidebarPopupButton, useSidebarPopup } from "./SidebarPopup";

const WIDTH = 340;

function list<T>(value: T[] | null | undefined): T[] {
  return Array.isArray(value) ? value : [];
}

type Channel = "cable" | "network" | "bluetooth" | "ssh";

const CHANNELS: Record<Channel, { icon: string; title: string; hint: string }> = {
  cable: { icon: "🔌", title: "USB", hint: "Plugged into this PC" },
  network: { icon: "📶", title: "Wi-Fi", hint: "Reached over your home or office network" },
  bluetooth: { icon: "🔵", title: "Bluetooth", hint: "Paired with this PC" },
  ssh: { icon: "🔐", title: "SSH", hint: "Remote computers and boards" },
};

function ChannelHeader({ channel }: { channel: Channel }) {
  const c = CHANNELS[channel];
  return (
    <div
      title={c.hint}
      style={{
        display: "flex",
        alignItems: "center",
        gap: 8,
        padding: "8px 16px 6px",
        borderTop: "1px solid var(--x-border-strong)",
        background: "var(--x-hover-bg)",
      }}
    >
      <span aria-hidden="true">{c.icon}</span>
      <span style={{ fontSize: 13, fontWeight: 600 }}>{c.title}</span>
    </div>
  );
}

function isWifiPhone(serial: string): boolean {
  return serial.includes(":") || serial.includes("._adb-tls-connect");
}

function isNetworkPrinter(p: DevicePrinterInfo): boolean {
  const port = p.port_name.trim();
  if (/^(usb\d*|dot4|lpt\d*:?)$/i.test(port)) return false;
  const hay = `${p.name} ${port} ${p.driver_name}`;
  return (
    /\b(network|wi-?fi|wireless|wsd|ipp|escl|epsonnet)\b/i.test(hay) ||
    /^(ip_|wsd-|https?:|\\\\|\d{1,3}(?:\.\d{1,3}){3})/i.test(port)
  );
}

function isNetworkScanner(s: DeviceScannerInfo): boolean {
  return /\b(network|wi-?fi|wireless|wsd|escl|ipp)\b/i.test(`${s.name} ${s.device_id}`);
}

function BoltIcon() {
  return (
    <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      <path d="M13 2 4 14h7l-1 8 9-12h-7z" />
    </svg>
  );
}

const rowStyle: CSSProperties = {
  display: "flex",
  alignItems: "center",
  justifyContent: "space-between",
  gap: 8,
  padding: "4px 16px",
  fontSize: 12,
};

function DeviceRow({ name, detail, ok = true }: { name: string; detail?: string; ok?: boolean }) {
  return (
    <div style={rowStyle}>
      <span style={{ display: "flex", alignItems: "center", gap: 6, minWidth: 0 }}>
        <span style={{ color: ok ? "var(--x-success)" : "var(--x-text-2)", fontSize: 10 }} aria-hidden="true">
          ●
        </span>
        <span style={{ overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap", fontWeight: 500 }}>{name}</span>
      </span>
      {detail && (
        <span style={{ color: "var(--x-text-2)", fontSize: 11, flexShrink: 0, maxWidth: "48%", overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>
          {detail}
        </span>
      )}
    </div>
  );
}

interface SavedItem {
  id: string;
  name: string;
  detail: string;
}

export default function ActuatorsMenu({ onOpenApp: _onOpenApp }: { onOpenApp: (app: ConnectorApp) => void }) {
  const popup = useSidebarPopup(WIDTH);
  const [info, setInfo] = useState<PcInfo | null>(null);
  const [castDevices, setCastDevices] = useState<CastDevice[]>([]);
  const [castActive, setCastActive] = useState(false);
  const [haCount, setHaCount] = useState<number | null>(null);
  const [mqttDevices, setMqttDevices] = useState<SavedItem[]>([]);
  const [serialDevices, setSerialDevices] = useState<SavedItem[]>([]);
  const [btPorts, setBtPorts] = useState<Set<string>>(new Set());
  const [printers, setPrinters] = useState<DevicePrinterInfo[]>([]);
  const [scanners, setScanners] = useState<DeviceScannerInfo[]>([]);
  const [phones, setPhones] = useState<AndroidPhone[]>([]);
  const [workstations, setWorkstations] = useState<WorkstationInfo[]>([]);
  const [localWorker, setLocalWorker] = useState<LocalWorkerStatus | null>(null);
  const [bleDevices, setBleDevices] = useState<SavedItem[]>([]);
  const [btClassic, setBtClassic] = useState<BluetoothDeviceInfo[]>([]);
  const [robots, setRobots] = useState<Robot[]>([]);
  const [cars, setCars] = useState<Car[]>([]);
  const [drones, setDrones] = useState<Drone[]>([]);
  const [boats, setBoats] = useState<Boat[]>([]);
  const [wizard, setWizard] = useState(false);
  const [phonePairing, setPhonePairing] = useState<MobilePairingInfo | null>(null);
  const [phonePairBusy, setPhonePairBusy] = useState(false);
  const [phonePairNote, setPhonePairNote] = useState<string | null>(null);
  const [phonePairError, setPhonePairError] = useState<string | null>(null);

  const refresh = useCallback(() => {
    pcInfo()
      .then(setInfo)
      .catch(() => setInfo({ available: false }));
    void Promise.all([
      listCastDevices().catch((): CastDevice[] => []),
      castStatus().catch(() => ({ active: false })),
    ]).then(([devs, st]) => {
      setCastDevices(list(devs));
      setCastActive(Boolean(st?.active));
    });
    listRobots().then((v) => setRobots(list(v))).catch(() => setRobots([]));
    listCars().then((v) => setCars(list(v))).catch(() => setCars([]));
    listDrones().then((v) => setDrones(list(v))).catch(() => setDrones([]));
    listBoats().then((v) => setBoats(list(v))).catch(() => setBoats([]));
    listDevicePrinters().then((v) => setPrinters(list(v))).catch(() => setPrinters([]));
    listDeviceScanners().then((v) => setScanners(list(v))).catch(() => setScanners([]));
    androidPhones().then((r) => setPhones(list(r?.phones))).catch(() => setPhones([]));
    listWorkstations().then((v) => setWorkstations(list(v))).catch(() => setWorkstations([]));
    getLocalWorkerStatus().then(setLocalWorker).catch(() => setLocalWorker(null));
    getMobilePairingStatus().then(setPhonePairing).catch(() => setPhonePairing(null));
    listBleDevices()
      .then((v) => setBleDevices(list(v).map((d) => ({ id: d.id, name: d.name, detail: d.address }))))
      .catch(() => setBleDevices([]));
    scanBluetoothDevices()
      .then((v) => setBtClassic(list(v).filter((d) => d.paired || d.connected)))
      .catch(() => setBtClassic([]));
    listSerialPorts()
      .then((ports) => setBtPorts(new Set(list(ports).filter((p) => /bluetooth/i.test(p.description)).map((p) => p.port.toUpperCase()))))
      .catch(() => setBtPorts(new Set()));
    listSerialDevices()
      .then((v) => setSerialDevices(list(v).map((d: SerialDevice) => ({ id: d.id, name: d.name, detail: `${d.port} · ${d.baud_rate} baud` }))))
      .catch(() => setSerialDevices([]));
    void (async () => {
      try {
        const config = await getSmartHomeConfig();
        if (config.mqtt_configured) {
          listMqttDevices()
            .then((v) => setMqttDevices(list(v).map((d) => ({ id: d.id, name: d.name, detail: d.topic }))))
            .catch(() => setMqttDevices([]));
        } else {
          setMqttDevices([]);
        }
        if (config.ha_configured) {
          const entities = await listSmartHomeStates();
          setHaCount(list(entities).length);
        } else {
          setHaCount(null);
        }
      } catch {
        setMqttDevices([]);
        setHaCount(null);
      }
    })();
  }, []);

  useEffect(refresh, [refresh]);
  useEffect(() => {
    if (popup.open) refresh();
  }, [popup.open, refresh]);

  const usbSerial = serialDevices.filter((d) => !btPorts.has((d.detail.split(" ")[0] ?? "").toUpperCase()));
  const btSerial = serialDevices.filter((d) => btPorts.has((d.detail.split(" ")[0] ?? "").toUpperCase()));
  const usbPhones = phones.filter((p) => !isWifiPhone(p.serial));
  const wifiPhones = phones.filter((p) => isWifiPhone(p.serial));
  const usbPrinters = printers.filter((p) => !isNetworkPrinter(p));
  const netPrinters = printers.filter((p) => isNetworkPrinter(p));
  const usbScanners = scanners.filter((s) => !isNetworkScanner(s));
  const netScanners = scanners.filter((s) => isNetworkScanner(s));

  const hasCast = castDevices.length > 0 || castActive;
  const hasUsbPrintScan = usbPrinters.length > 0 || usbScanners.length > 0;
  const hasNetPrintScan = netPrinters.length > 0 || netScanners.length > 0;
  const hasCable = usbSerial.length > 0 || usbPhones.length > 0 || hasUsbPrintScan;
  const hasNetwork = haCount !== null || mqttDevices.length > 0 || wifiPhones.length > 0 || hasNetPrintScan;
  const hasBluetooth = btSerial.length > 0 || bleDevices.length > 0 || btClassic.length > 0;

  const totalCount =
    (info?.available ? 1 : 0) +
    (hasCast ? Math.max(1, castDevices.length) : 0) +
    (haCount !== null ? 1 : 0) +
    mqttDevices.length +
    serialDevices.length +
    (printers.length > 0 ? 1 : 0) +
    (scanners.length > 0 ? 1 : 0) +
    phones.filter((p) => p.state === "device").length +
    workstations.length +
    bleDevices.length +
    btClassic.length +
    robots.length +
    cars.length +
    drones.length +
    boats.length;

  const openWizard = () => {
    popup.close();
    setWizard(true);
  };

  const pcSummary = info?.status
    ? [
        info.status.volume !== null && info.status.volume !== undefined ? `Volume ${info.status.volume}%` : null,
        info.status.battery !== null && info.status.battery !== undefined ? `Battery ${info.status.battery}%` : null,
      ]
        .filter(Boolean)
        .join(" · ") || "Ready"
    : "Ready";

  useEffect(() => {
    if (!popup.open || !phonePairing?.active || phonePairing.connected) return;
    let cancelled = false;
    const t = window.setInterval(() => {
      void getMobilePairingStatus()
        .then((st) => {
          if (!cancelled) setPhonePairing(st);
        })
        .catch(() => {});
    }, 1500);
    return () => {
      cancelled = true;
      window.clearInterval(t);
    };
  }, [popup.open, phonePairing?.active, phonePairing?.connected]);

  async function handlePairWifi() {
    setPhonePairBusy(true);
    setPhonePairError(null);
    setPhonePairNote(null);
    try {
      const st = await startMobilePairing("scan");
      setPhonePairing(st);
    } catch (err) {
      setPhonePairError(err instanceof Error ? err.message : String(err));
    } finally {
      setPhonePairBusy(false);
    }
  }

  async function handlePairUsb() {
    setPhonePairBusy(true);
    setPhonePairError(null);
    setPhonePairNote(null);
    try {
      const res = await pairAdbMobile("scan");
      setPhonePairing({
        active: res.active,
        connected: false,
        url: res.usb_url,
        port: res.port,
        qr_svg_data_url: res.qr_svg_data_url,
      });
      setPhonePairNote(`USB ADB active (${res.serial})${res.opened_on_phone ? " — opened on phone" : ""}`);
    } catch (err) {
      setPhonePairError(err instanceof Error ? err.message : String(err));
    } finally {
      setPhonePairBusy(false);
    }
  }

  async function handleDisconnectPhone() {
    setPhonePairBusy(true);
    setPhonePairError(null);
    setPhonePairNote(null);
    try {
      await stopMobilePairing();
      setPhonePairing(null);
    } catch (err) {
      setPhonePairError(err instanceof Error ? err.message : String(err));
    } finally {
      setPhonePairBusy(false);
    }
  }

  return (
    <>
      <SidebarPopupButton
        icon={<BoltIcon />}
        label="Actuators"
        count={totalCount}
        open={popup.open}
        onClick={popup.toggle}
        buttonRef={popup.buttonRef}
        title="Connected devices the Assistant can control"
      />
      {popup.anchor && (
        <PopupPanel anchor={popup.anchor} width={WIDTH} popupRef={popup.popupRef} label="Actuators">
          <PopupHeader title="Actuators" subtitle="Connected devices the Assistant can control for you." />
          <div style={{ padding: "0 16px 10px" }}>
            <button
              type="button"
              onClick={openWizard}
              style={{
                width: "100%",
                background: "#8ab4f8",
                color: "#202124",
                border: "none",
                borderRadius: 10,
                padding: "9px 12px",
                fontSize: 13,
                fontWeight: 600,
                cursor: "pointer",
              }}
            >
              + Connect a device
            </button>
          </div>

          {(info === null || info.available) && (
            <PopupSection title="This PC">
              {info === null ? (
                <div style={{ padding: "4px 16px 8px", fontSize: 12, color: "var(--x-text-2)" }}>Checking…</div>
              ) : (
                <DeviceRow name="This PC" detail={pcSummary} />
              )}
              {localWorker?.active && (
                <DeviceRow name="Worker Mode (QR)" detail={localWorker.url || "Running"} ok />
              )}
            </PopupSection>
          )}

          {(usbPhones.length === 0 && wifiPhones.length === 0 || (phonePairing?.active && !phonePairing.connected)) && (
            <PopupSection title="Phone Companion (Wi-Fi QR / USB)">
              {phonePairing?.active ? (
                <div style={{ padding: "4px 16px 8px", display: "flex", flexDirection: "column", gap: 8 }}>
                  <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", gap: 8 }}>
                    <span style={{ display: "flex", alignItems: "center", gap: 6, fontSize: 12, fontWeight: 500 }}>
                      <span style={{ color: phonePairing.connected ? "var(--x-success)" : "var(--x-warn)", fontSize: 10 }}>●</span>
                      {phonePairing.connected ? (phonePairing.device_name || "Phone") : "Waiting for phone…"}
                    </span>
                    <button
                      type="button"
                      disabled={phonePairBusy}
                      onClick={() => void handleDisconnectPhone()}
                      style={{ fontSize: 11, padding: "3px 8px", color: "var(--x-danger)" }}
                    >
                      Disconnect
                    </button>
                  </div>
                  {phonePairNote && <div style={{ fontSize: 11, color: "var(--x-success)" }}>{phonePairNote}</div>}
                  {phonePairError && <div style={{ fontSize: 11, color: "var(--x-danger)" }}>{phonePairError}</div>}
                  {!phonePairing.connected && phonePairing.qr_svg_data_url && (
                    <img
                      src={phonePairing.qr_svg_data_url}
                      alt="Phone Pairing QR"
                      style={{ width: 150, height: 150, alignSelf: "center", background: "#fff", borderRadius: 8, padding: 5 }}
                    />
                  )}
                  {!phonePairing.connected && phonePairing.url && (
                    <div style={{ fontSize: 10.5, color: "var(--x-text-2)", wordBreak: "break-all", fontFamily: "monospace" }}>
                      {phonePairing.url}
                    </div>
                  )}
                </div>
              ) : (
                <div style={{ padding: "4px 16px 8px", display: "flex", flexDirection: "column", gap: 6 }}>
                  <div style={{ display: "flex", gap: 6 }}>
                    <button
                      type="button"
                      disabled={phonePairBusy}
                      onClick={() => void handlePairWifi()}
                      style={{ flex: 1, fontSize: 11.5, padding: "5px 8px" }}
                    >
                      📶 Wi-Fi (QR)
                    </button>
                    <button
                      type="button"
                      disabled={phonePairBusy}
                      onClick={() => void handlePairUsb()}
                      style={{ flex: 1, fontSize: 11.5, padding: "5px 8px" }}
                    >
                      🔌 USB Cable
                    </button>
                  </div>
                  {phonePairError && <div style={{ fontSize: 11, color: "var(--x-danger)" }}>{phonePairError}</div>}
                </div>
              )}
            </PopupSection>
          )}

          {hasCast && (
            <PopupSection title="TV & Cast">
              {castDevices.length > 0 ? (
                castDevices.map((d) => <DeviceRow key={d.uuid} name={d.name} detail={d.model || d.host} />)
              ) : (
                <DeviceRow name="Cast session active" />
              )}
            </PopupSection>
          )}

          {robots.length > 0 && (
            <PopupSection title="Robots & robot cars">
              {robots.map((r) => (
                <DeviceRow key={r.id} name={r.name} detail={r.kind} />
              ))}
            </PopupSection>
          )}

          {drones.length > 0 && (
            <PopupSection title="Drones">
              {drones.map((d) => (
                <DeviceRow key={d.id} name={d.name} detail={d.kind} />
              ))}
            </PopupSection>
          )}

          {boats.length > 0 && (
            <PopupSection title="Robot boats">
              {boats.map((b) => (
                <DeviceRow key={b.id} name={b.name} detail={b.address} />
              ))}
            </PopupSection>
          )}

          {cars.length > 0 && (
            <PopupSection title="My car">
              {cars.map((c) => (
                <DeviceRow key={c.id} name={c.name} detail={`${c.entities.length} entities`} />
              ))}
            </PopupSection>
          )}

          {hasCable && (
            <>
              <ChannelHeader channel="cable" />
              {usbSerial.length > 0 && (
                <PopupSection title="Boards (Arduino, ESP32…)">
                  {usbSerial.map((d) => (
                    <DeviceRow key={d.id} name={d.name} detail={d.detail} />
                  ))}
                </PopupSection>
              )}
              {usbPhones.length > 0 && (
                <PopupSection title="Phone">
                  {usbPhones.map((p) => (
                    <div key={p.serial} style={rowStyle}>
                      <span style={{ display: "flex", alignItems: "center", gap: 6, minWidth: 0 }}>
                        <span style={{ color: p.state === "device" ? "var(--x-success)" : "var(--x-text-2)", fontSize: 10 }} aria-hidden="true">
                          ●
                        </span>
                        <span style={{ overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap", fontWeight: 500 }}>
                          {(p.model || p.serial).replace(/_/g, " ")}
                        </span>
                      </span>
                      <span style={{ display: "flex", alignItems: "center", gap: 6, flexShrink: 0 }}>
                        <span style={{ color: "var(--x-text-2)", fontSize: 11 }}>
                          {phonePairing?.connected ? "Connected" : p.state}
                        </span>
                        {phonePairing?.active ? (
                          <button
                            type="button"
                            disabled={phonePairBusy}
                            onClick={() => void handleDisconnectPhone()}
                            style={{ fontSize: 11, padding: "2px 7px", color: "var(--x-danger)" }}
                          >
                            Disconnect
                          </button>
                        ) : (
                          p.state === "device" && (
                            <button
                              type="button"
                              disabled={phonePairBusy}
                              onClick={() => void handlePairUsb()}
                              style={{ fontSize: 11, padding: "2px 7px" }}
                            >
                              Connect
                            </button>
                          )
                        )}
                      </span>
                    </div>
                  ))}
                </PopupSection>
              )}
              {hasUsbPrintScan && (
                <PopupSection title="Printers & scanners">
                  {usbPrinters.map((p) => (
                    <DeviceRow key={p.name} name={p.name} detail={p.is_default ? "Default printer" : "Printer"} />
                  ))}
                  {usbScanners.map((s) => (
                    <DeviceRow key={s.name} name={s.name} detail="Scanner" />
                  ))}
                </PopupSection>
              )}
            </>
          )}

          {hasNetwork && (
            <>
              <ChannelHeader channel="network" />
              {haCount !== null && (
                <PopupSection title="Home Assistant">
                  <DeviceRow name="Home Assistant" detail={`${haCount} entities`} />
                </PopupSection>
              )}
              {mqttDevices.length > 0 && (
                <PopupSection title="MQTT devices">
                  {mqttDevices.map((d) => (
                    <DeviceRow key={d.id} name={d.name} detail={d.detail} />
                  ))}
                </PopupSection>
              )}
              {wifiPhones.length > 0 && (
                <PopupSection title="Phone">
                  {wifiPhones.map((p) => (
                    <div key={p.serial} style={rowStyle}>
                      <span style={{ display: "flex", alignItems: "center", gap: 6, minWidth: 0 }}>
                        <span style={{ color: p.state === "device" ? "var(--x-success)" : "var(--x-text-2)", fontSize: 10 }} aria-hidden="true">
                          ●
                        </span>
                        <span style={{ overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap", fontWeight: 500 }}>
                          {(p.model || p.serial).replace(/_/g, " ")}
                        </span>
                      </span>
                      <span style={{ display: "flex", alignItems: "center", gap: 6, flexShrink: 0 }}>
                        <span style={{ color: "var(--x-text-2)", fontSize: 11 }}>
                          {phonePairing?.connected ? "Connected" : p.state}
                        </span>
                        {phonePairing?.active ? (
                          <button
                            type="button"
                            disabled={phonePairBusy}
                            onClick={() => void handleDisconnectPhone()}
                            style={{ fontSize: 11, padding: "2px 7px", color: "var(--x-danger)" }}
                          >
                            Disconnect
                          </button>
                        ) : (
                          <button
                            type="button"
                            disabled={phonePairBusy}
                            onClick={() => void handlePairWifi()}
                            style={{ fontSize: 11, padding: "2px 7px" }}
                          >
                            Connect
                          </button>
                        )}
                      </span>
                    </div>
                  ))}
                </PopupSection>
              )}
              {hasNetPrintScan && (
                <PopupSection title="Printers & scanners">
                  {netPrinters.map((p) => (
                    <DeviceRow key={p.name} name={p.name} detail={p.is_default ? "Default printer" : "Printer"} />
                  ))}
                  {netScanners.map((s) => (
                    <DeviceRow key={s.name} name={s.name} detail="Scanner" />
                  ))}
                </PopupSection>
              )}
            </>
          )}

          {hasBluetooth && (
            <>
              <ChannelHeader channel="bluetooth" />
              {btClassic.length > 0 && (
                <PopupSection title="Bluetooth devices">
                  {btClassic.map((d) => (
                    <DeviceRow
                      key={d.id}
                      name={d.name}
                      detail={d.connected ? "Connected" : "Paired"}
                      ok={d.connected}
                    />
                  ))}
                </PopupSection>
              )}
              {btSerial.length > 0 && (
                <PopupSection title="Bluetooth serial boards">
                  {btSerial.map((d) => (
                    <DeviceRow key={d.id} name={d.name} detail={d.detail} />
                  ))}
                </PopupSection>
              )}
              {bleDevices.length > 0 && (
                <PopupSection title="Bluetooth LE devices">
                  {bleDevices.map((d) => (
                    <DeviceRow key={d.id} name={d.name} detail={d.detail} />
                  ))}
                </PopupSection>
              )}
            </>
          )}

          {workstations.length > 0 && (
            <>
              <ChannelHeader channel="ssh" />
              <PopupSection title="Workstations">
                {workstations.map((w) => (
                  <DeviceRow key={w.id} name={w.name} detail={w.host} />
                ))}
              </PopupSection>
            </>
          )}

        </PopupPanel>
      )}
      {wizard && <ConnectDeviceWizard onClose={() => setWizard(false)} onChanged={refresh} />}
    </>
  );
}
