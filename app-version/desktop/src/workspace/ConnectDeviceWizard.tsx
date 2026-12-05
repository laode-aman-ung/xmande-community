/**
 * "Connect a device": a step-by-step guide for people who don't know what a COM port, an MQTT
 * topic or a GATT characteristic is. It asks how the device connects, finds what it can by
 * itself (USB boards, phones, printers, Bluetooth devices nearby), asks what kind of thing it
 * is (a light, a switch…) and fills in the technical settings from that, and puts the risk
 * as a plain question: may the Assistant switch it by itself, or should it ask first?
 *
 * Everything it saves is the same as the advanced forms in the Smart Home app, which stay
 * there for anything unusual.
 */
import { type CSSProperties, type ReactNode, useEffect, useState } from "react";
import { type AndroidPhone, androidPhones } from "../lib/androidApi";
import {
  type DevicePrinterInfo,
  type LocalWorkerStatus,
  getLocalWorkerStatus,
  getSmartHomeConfig,
  listDevicePrinters,
  probeWorkstation,
  saveSmartHomeConfig,
  saveWorkstation,
  startLocalWorker,
  stopLocalWorker,
} from "../lib/api";
import {
  type BleNearby,
  type BluetoothDeviceInfo,
  READING_PRESETS,
  pairBluetoothDevice,
  parseReadings,
  readBleSensors,
  receiveBluetoothFile,
  saveBleDevice,
  scanBle,
  scanBluetoothDevices,
  sendBluetoothFile,
  setDefaultAudioOutput,
  unpairBluetoothDevice,
} from "../lib/bleApi";
import { saveMqttDevice, sendMqttDeviceCommand } from "../lib/mqttDevicesApi";
import { type SerialPort, listSerialDevices, listSerialPorts, saveSerialDevice, sendSerialDeviceCommand } from "../lib/serialDevicesApi";
import {
  type Robot,
  type RobotAction,
  type RosProbe,
  SERVO_TYPES,
  type ServoProtocol,
  actionLabel,
  probeRos,
  runRobotAction,
  saveRobot,
  scanServos,
  stopRobot,
  walkActions,
} from "../lib/robotsApi";
import { type CarCandidate, carAction, carCandidates, carStatus, saveCar } from "../lib/carsApi";
import { droneStatus, saveDrone } from "../lib/dronesApi";
import { boatStatus, saveBoat } from "../lib/boatsApi";
import { type CastDevice, errorText as castErrorText, listCastDevices } from "../lib/castApi";
import RobotTeach from "./RobotTeach";
import WifiPhoneConnect from "./WifiPhoneConnect";

// --- Look ---

const overlay: CSSProperties = {
  position: "fixed",
  inset: 0,
  background: "rgba(0,0,0,.55)",
  display: "flex",
  alignItems: "center",
  justifyContent: "center",
  zIndex: 2000,
};
const card: CSSProperties = {
  width: 480,
  maxWidth: "calc(100vw - 32px)",
  maxHeight: "calc(100vh - 48px)",
  overflowY: "auto",
  background: "var(--x-l3)",
  border: "1px solid var(--x-border-strong)",
  borderRadius: 16,
  boxShadow: "var(--x-shadow-pop)",
  color: "var(--x-text)",
  padding: "18px 20px 20px",
};
const big: CSSProperties = {
  boxSizing: "border-box",
  display: "flex",
  alignItems: "center",
  gap: 14,
  width: "100%",
  textAlign: "left",
  background: "var(--x-l4)",
  border: "1px solid var(--x-border-strong)",
  borderRadius: 12,
  color: "var(--x-text)",
  padding: "12px 14px",
  cursor: "pointer",
};
const button: CSSProperties = {
  background: "var(--x-l4)",
  border: "none",
  color: "var(--x-text)",
  borderRadius: 8,
  padding: "8px 14px",
  fontSize: 13,
  cursor: "pointer",
};
const primary: CSSProperties = { ...button, background: "#8ab4f8", color: "#202124", fontWeight: 600 };
const input: CSSProperties = {
  width: "100%",
  boxSizing: "border-box",
  background: "var(--x-l4)",
  color: "var(--x-text)",
  border: "1px solid var(--x-border-strong)",
  borderRadius: 8,
  padding: "8px 10px",
  fontSize: 13,
};
const hint: CSSProperties = { fontSize: 12, color: "var(--x-text-2)", lineHeight: 1.5 };

function Choice({ icon, title, detail, onClick }: { icon: string; title: string; detail: string; onClick: () => void }) {
  return (
    <button type="button" style={big} onClick={onClick}>
      <span style={{ fontSize: 24, width: 32, textAlign: "center" }} aria-hidden="true">
        {icon}
      </span>
      <span style={{ flex: 1 }}>
        <span style={{ display: "block", fontSize: 14, fontWeight: 600 }}>{title}</span>
        <span style={{ display: "block", fontSize: 12, color: "var(--x-text-2)", marginTop: 2 }}>{detail}</span>
      </span>
      <span style={{ color: "var(--x-text-2)" }}>›</span>
    </button>
  );
}

function Field({ label, help, children }: { label: string; help?: string; children: ReactNode }) {
  return (
    <label style={{ display: "flex", flexDirection: "column", gap: 4, fontSize: 13 }}>
      <span>{label}</span>
      {children}
      {help && <span style={hint}>{help}</span>}
    </label>
  );
}

// --- What kind of thing is it? ---

type Kind = "light" | "switch" | "custom";

const KINDS: { id: Kind; icon: string; title: string; detail: string; autonomous: boolean }[] = [
  { id: "light", icon: "💡", title: "A light or LED", detail: "Turns on and off", autonomous: true },
  { id: "switch", icon: "🔌", title: "A switch or relay", detail: "Fan, pump, heater, appliance…", autonomous: false },
  { id: "custom", icon: "⚙️", title: "Something else", detail: "You type the commands it understands", autonomous: false },
];

/** What the Assistant may do without asking, in plain words. */
function AutonomyQuestion({ value, onChange }: { value: boolean; onChange: (v: boolean) => void }) {
  return (
    <div style={{ display: "flex", flexDirection: "column", gap: 6, fontSize: 13 }}>
      <span>When you ask the Assistant to use it…</span>
      <label style={{ display: "flex", gap: 8, alignItems: "flex-start", cursor: "pointer" }}>
        <input type="radio" checked={value} onChange={() => onChange(true)} />
        <span>
          It may switch it by itself <span style={hint}>— fine for lights and other harmless things</span>
        </span>
      </label>
      <label style={{ display: "flex", gap: 8, alignItems: "flex-start", cursor: "pointer" }}>
        <input type="radio" checked={!value} onChange={() => onChange(false)} />
        <span>
          It should ask me first, every time <span style={hint}>— safer for pumps, heaters, locks</span>
        </span>
      </label>
    </div>
  );
}

/** Shared last step for boards and smart plugs: what is it, what's it called, may the Assistant switch it. */
function DescribeDevice({
  defaultName,
  sendsLabel,
  presetCommands,
  onSave,
  onBack,
}: {
  defaultName: string;
  sendsLabel: string;
  presetCommands: (kind: Kind) => Record<string, string>;
  onSave: (name: string, commands: Record<string, string>, autonomous: boolean) => Promise<void>;
  onBack: () => void;
}) {
  const [kind, setKind] = useState<Kind | null>(null);
  const [name, setName] = useState(defaultName);
  const [custom, setCustom] = useState("on=ON, off=OFF");
  const [autonomous, setAutonomous] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  if (!kind) {
    return (
      <>
        <p style={{ margin: "0 0 10px", fontSize: 14 }}>What is it?</p>
        <div style={{ display: "flex", flexDirection: "column", gap: 8 }}>
          {KINDS.map((k) => (
            <Choice
              key={k.id}
              icon={k.icon}
              title={k.title}
              detail={k.detail}
              onClick={() => {
                setKind(k.id);
                setAutonomous(k.autonomous);
                // A plain name to start from instead of a chip or topic name.
                if (k.id !== "custom") setName(k.id === "light" ? "Lamp" : "Switch");
              }}
            />
          ))}
        </div>
        <Footer onBack={onBack} />
      </>
    );
  }

  const commands =
    kind === "custom"
      ? Object.fromEntries(
          custom
            .split(/[\n,]/)
            .map((p) => p.split("="))
            .filter((p) => p.length >= 2 && p[0].trim())
            .map(([k, ...v]) => [k.trim(), v.join("=").trim()]),
        )
      : presetCommands(kind);

  async function save() {
    setBusy(true);
    setError(null);
    try {
      await onSave(name.trim(), commands, autonomous);
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(false);
    }
  }

  return (
    <div style={{ display: "flex", flexDirection: "column", gap: 14 }}>
      <Field label="Name" help="This is what you'll call it, e.g. “turn on the desk lamp”.">
        <input style={input} value={name} onChange={(e) => setName(e.target.value)} autoFocus />
      </Field>
      {kind === "custom" ? (
        <Field label="Commands" help={`Each command is a word and what XMANDE ${sendsLabel}, e.g. open=OPEN, close=CLOSE.`}>
          <input style={input} value={custom} onChange={(e) => setCustom(e.target.value)} />
        </Field>
      ) : (
        <div style={hint}>
          XMANDE will send {Object.values(commands).map((c) => `“${c}”`).join(" / ")} for {Object.keys(commands).join(" / ")}.
        </div>
      )}
      <AutonomyQuestion value={autonomous} onChange={setAutonomous} />
      {error && <div style={{ color: "var(--x-danger)", fontSize: 12 }}>{error}</div>}
      <Footer onBack={() => setKind(null)}>
        <button type="button" style={primary} disabled={busy || !name.trim() || Object.keys(commands).length === 0} onClick={() => void save()}>
          {busy ? "Saving…" : "Save"}
        </button>
      </Footer>
    </div>
  );
}

function Footer({ onBack, children }: { onBack?: () => void; children?: ReactNode }) {
  return (
    <div style={{ display: "flex", justifyContent: "space-between", marginTop: 16, gap: 8 }}>
      {onBack ? (
        <button type="button" style={button} onClick={onBack}>
          ‹ Back
        </button>
      ) : (
        <span />
      )}
      <span style={{ display: "flex", gap: 8 }}>{children}</span>
    </div>
  );
}

// --- Steps ---

type Step =
  | { kind: "channel" }
  | { kind: "cable" }
  | { kind: "bluetooth" }
  | { kind: "wifi" }
  | { kind: "remote" }
  | { kind: "robot" }
  | { kind: "robot-ros" }
  | { kind: "robot-servo" }
  | { kind: "car" }
  | { kind: "car-kit" }
  | { kind: "car-ros" }
  | { kind: "car-real" }
  | { kind: "drone" }
  | { kind: "boat" }
  | { kind: "boat-ardupilot" }
  | { kind: "boat-kit" }
  | { kind: "boat-ros" }
  | { kind: "board"; port: string; label: string; back: Step }
  | { kind: "plug" }
  | { kind: "home-assistant" }
  | { kind: "phone-wifi" }
  | { kind: "tv-cast" }
  | { kind: "bt-device"; device: BluetoothDeviceInfo }
  | { kind: "ble-sensor"; device: BleNearby }
  | { kind: "worker-share" }
  | { kind: "done"; name: string; say: string[]; tests: Test[] };

/** A button on the last screen that tries the new device right away (the user's own click). */
interface Test {
  label: string;
  run: () => Promise<string>;
}
type OnDone = (name: string, say: string[], tests?: Test[]) => void;

/** One "Try it" button per command (at most three), e.g. Turn on / Turn off. */
function commandTests(commands: Record<string, string>, send: (command: string) => Promise<string>): Test[] {
  return Object.keys(commands)
    .slice(0, 3)
    .map((c) => ({ label: c === "on" ? "Turn on" : c === "off" ? "Turn off" : c.charAt(0).toUpperCase() + c.slice(1), run: () => send(c) }));
}

const TITLES: Record<Step["kind"], string> = {
  channel: "Connect a device",
  cable: "Plugged in with a cable",
  bluetooth: "Bluetooth",
  wifi: "Over Wi-Fi",
  remote: "A computer over the network",
  robot: "A robot",
  "robot-ros": "Robot over Wi-Fi (ROS 2)",
  "robot-servo": "Robot with servos on a cable",
  car: "A smart car",
  "car-kit": "Robot car kit",
  "car-ros": "ROS robot car (Wi-Fi)",
  "car-real": "My car (through Home Assistant)",
  drone: "A drone",
  boat: "A robot boat",
  "boat-ardupilot": "ArduPilot / PX4 boat",
  "boat-kit": "RC boat kit",
  "boat-ros": "ROS boat (Wi-Fi)",
  board: "A board on a cable or Bluetooth",
  plug: "Smart plug or switch (Tasmota)",
  "home-assistant": "Home Assistant",
  "phone-wifi": "Android phone over Wi-Fi",
  "tv-cast": "Chromecast / Google TV",
  "bt-device": "Bluetooth device",
  "ble-sensor": "Bluetooth sensor",
  "worker-share": "Share this PC as Worker",
  done: "All set",
};

const ON_OFF = { on: "ON", off: "OFF" };

export default function ConnectDeviceWizard({ onClose, onChanged }: { onClose: () => void; onChanged: () => void }) {
  const [step, setStep] = useState<Step>({ kind: "channel" });

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => e.key === "Escape" && onClose();
    document.addEventListener("keydown", onKey);
    return () => document.removeEventListener("keydown", onKey);
  }, [onClose]);

  const finish: OnDone = (name, say, tests = []) => {
    onChanged();
    setStep({ kind: "done", name, say, tests });
  };

  return (
    <div style={overlay} onMouseDown={(e) => e.target === e.currentTarget && onClose()}>
      <div role="dialog" aria-label="Connect a device" style={card}>
        <div style={{ display: "flex", alignItems: "center", marginBottom: 14 }}>
          <strong style={{ flex: 1, fontSize: 17 }}>{TITLES[step.kind]}</strong>
          <button type="button" style={{ ...button, padding: "4px 10px" }} onClick={onClose} aria-label="Close">
            ✕
          </button>
        </div>

        {step.kind === "channel" && (
          <>
            <p style={{ margin: "0 0 12px", fontSize: 14 }}>How does it connect to this PC?</p>
            <div style={{ display: "flex", flexDirection: "column", gap: 8 }}>
              <Choice icon="🔌" title="With a USB cable" detail="Arduino or ESP32 boards, phones, printers" onClick={() => setStep({ kind: "cable" })} />
              <Choice icon="📶" title="Over Wi-Fi" detail="Smart plugs, Home Assistant, phones, Chromecast / Google TV" onClick={() => setStep({ kind: "wifi" })} />
              <Choice icon="🔵" title="With Bluetooth" detail="Sensors and gadgets nearby, Bluetooth boards" onClick={() => setStep({ kind: "bluetooth" })} />
              <Choice icon="🖥" title="Another computer" detail="A server, PC or Raspberry Pi on your network" onClick={() => setStep({ kind: "remote" })} />
              <Choice icon="⚡" title="Share this PC as Worker" detail="Show a QR code so your phone can connect to this PC as a Worker" onClick={() => setStep({ kind: "worker-share" })} />
              <Choice icon="🤖" title="A robot" detail="A humanoid or other robot — over Wi-Fi or a servo cable" onClick={() => setStep({ kind: "robot" })} />
              <Choice icon="🚗" title="A smart car" detail="A robot car kit, a ROS rover, or your own connected car" onClick={() => setStep({ kind: "car" })} />
              <Choice icon="🛸" title="A drone" detail="DJI/Ryze Tello, or an ArduPilot / PX4 drone" onClick={() => setStep({ kind: "drone" })} />
              <Choice icon="🚤" title="A robot boat" detail="An ArduPilot / PX4 boat, an RC boat kit, or a ROS boat" onClick={() => setStep({ kind: "boat" })} />
            </div>
          </>
        )}

        {step.kind === "cable" && <CableStep onBoard={(port, label) => setStep({ kind: "board", port, label, back: step })} onBack={() => setStep({ kind: "channel" })} />}
        {step.kind === "worker-share" && <WorkerShareStep onBack={() => setStep({ kind: "channel" })} onChanged={onChanged} />}

        {step.kind === "bluetooth" && (
          <BluetoothStep
            onBoard={(port, label) => setStep({ kind: "board", port, label, back: step })}
            onDevice={(device) => setStep({ kind: "bt-device", device })}
            onSensor={(device) => setStep({ kind: "ble-sensor", device })}
            onBack={() => setStep({ kind: "channel" })}
          />
        )}

        {step.kind === "bt-device" && (
          <BluetoothDeviceStep
            device={step.device}
            onBack={() => setStep({ kind: "bluetooth" })}
            onChanged={onChanged}
          />
        )}

        {step.kind === "board" && (
          <>
            <p style={{ ...hint, marginTop: 0 }}>Found: {step.label}</p>
            <DescribeDevice
              defaultName={step.label.replace(/\s*\(COM\d+\)\s*$/, "") || "My board"}
              sendsLabel="writes to the board"
              presetCommands={() => ON_OFF}
              onBack={() => setStep(step.back)}
              onSave={async (name, commands, autonomous) => {
                const saved = await saveSerialDevice({ name, port: step.port, baud_rate: 9600, commands, risk: autonomous ? "low" : "ask", newline: true });
                finish(name, [`turn on ${name}`, `turn off ${name}`], commandTests(commands, (c) => sendSerialDeviceCommand(saved.id, c)));
              }}
            />
            <details style={{ marginTop: 12, fontSize: 12 }}>
              <summary style={{ cursor: "pointer", color: "var(--x-info)" }}>Example Arduino code for ON / OFF</summary>
              <pre style={{ background: "var(--x-l2)", padding: 10, borderRadius: 8, overflowX: "auto", fontSize: 11 }}>{`void setup() { Serial.begin(9600); pinMode(LED_BUILTIN, OUTPUT); }
void loop() {
  if (Serial.available()) {
    String cmd = Serial.readStringUntil('\\n'); cmd.trim();
    if (cmd == "ON")  digitalWrite(LED_BUILTIN, HIGH);
    if (cmd == "OFF") digitalWrite(LED_BUILTIN, LOW);
  }
}`}</pre>
            </details>
          </>
        )}

        {step.kind === "wifi" && (
          <>
            <p style={{ margin: "0 0 12px", fontSize: 14 }}>What do you want to connect?</p>
            <div style={{ display: "flex", flexDirection: "column", gap: 8 }}>
              <Choice icon="🔌" title="A smart plug or switch" detail="With Tasmota inside (Sonoff, Athom, Shelly…)" onClick={() => setStep({ kind: "plug" })} />
              <Choice icon="🏠" title="Home Assistant" detail="Everything your Home Assistant already controls" onClick={() => setStep({ kind: "home-assistant" })} />
              <Choice icon="📱" title="An Android phone" detail="Control it without a cable" onClick={() => setStep({ kind: "phone-wifi" })} />
              <Choice icon="📺" title="Chromecast / Google TV" detail="Cast presentations, PDFs, or videos to your TV" onClick={() => setStep({ kind: "tv-cast" })} />
            </div>
            <Footer onBack={() => setStep({ kind: "channel" })} />
          </>
        )}

        {step.kind === "plug" && <PlugStep onBack={() => setStep({ kind: "wifi" })} onDone={finish} />}
        {step.kind === "home-assistant" && <HomeAssistantStep onBack={() => setStep({ kind: "wifi" })} onDone={finish} />}
        {step.kind === "tv-cast" && (
          <TvCastStep
            onBack={() => setStep({ kind: "wifi" })}
            onFound={(tv) => finish(tv.name, [`cast this PDF to ${tv.name}`, `play a video on ${tv.name}`])}
          />
        )}
        {step.kind === "phone-wifi" && (
          <>
            <WifiPhoneConnect startOpen onDone={onChanged} />
            <Footer onBack={() => setStep({ kind: "wifi" })}>
              <button type="button" style={primary} onClick={onClose}>
                Done
              </button>
            </Footer>
          </>
        )}

        {step.kind === "ble-sensor" && <BleSensorStep device={step.device} onBack={() => setStep({ kind: "bluetooth" })} onDone={finish} />}
        {step.kind === "remote" && <RemoteStep onBack={() => setStep({ kind: "channel" })} onDone={finish} />}

        {step.kind === "robot" && (
          <>
            <p style={{ margin: "0 0 12px", fontSize: 14 }}>How does XMANDE reach the robot?</p>
            <div style={{ display: "flex", flexDirection: "column", gap: 8 }}>
              <Choice
                icon="📶"
                title="Over Wi-Fi (ROS 2)"
                detail="Unitree, Booster, NAO/Pepper with ROS, research robots — needs rosbridge running on the robot"
                onClick={() => setStep({ kind: "robot-ros" })}
              />
              <Choice
                icon="🔌"
                title="Servos on a USB cable or Bluetooth"
                detail="Hobby humanoids: Hiwonder, Feetech, Dynamixel, or your own ESP32/Arduino board"
                onClick={() => setStep({ kind: "robot-servo" })}
              />
            </div>
            <div style={{ ...hint, marginTop: 12 }}>
              🛡 Safety: the Assistant asks for your click before every movement, walking speed is limited, and Stop always
              works at once.
            </div>
            <Footer onBack={() => setStep({ kind: "channel" })} />
          </>
        )}
        {step.kind === "robot-ros" && <RobotRosStep onBack={() => setStep({ kind: "robot" })} onDone={finish} />}
        {step.kind === "robot-servo" && <RobotServoStep onBack={() => setStep({ kind: "robot" })} onDone={finish} />}

        {step.kind === "car" && (
          <>
            <p style={{ margin: "0 0 12px", fontSize: 14 }}>Which kind of car?</p>
            <div style={{ display: "flex", flexDirection: "column", gap: 8 }}>
              <Choice
                icon="🏎"
                title="A robot car kit"
                detail="ESP32 or Arduino car — USB cable, Bluetooth (HC-05) or its Wi-Fi web page"
                onClick={() => setStep({ kind: "car-kit" })}
              />
              <Choice icon="🛰" title="A ROS robot car" detail="TurtleBot, JetBot, a ROS 2 rover — over Wi-Fi" onClick={() => setStep({ kind: "car-ros" })} />
              <Choice
                icon="🚗"
                title="My own car"
                detail="Tesla, BMW, Hyundai/Kia, Mercedes, VW… through Home Assistant: lock, climate, charging, battery"
                onClick={() => setStep({ kind: "car-real" })}
              />
            </div>
            <div style={{ ...hint, marginTop: 12 }}>
              🛡 Robot cars only drive in short moves that end with a stop, and the Assistant asks before each one. XMANDE never
              drives a real car.
            </div>
            <Footer onBack={() => setStep({ kind: "channel" })} />
          </>
        )}
        {step.kind === "drone" && <DroneStep onBack={() => setStep({ kind: "channel" })} onDone={finish} />}
        {step.kind === "boat" && (
          <>
            <p style={{ margin: "0 0 12px", fontSize: 14 }}>Which kind of boat?</p>
            <div style={{ display: "flex", flexDirection: "column", gap: 8 }}>
              <Choice
                icon="🛥"
                title="An ArduPilot or PX4 boat"
                detail="Pixhawk-type autopilot (ArduPilot Rover, boat frame) — telemetry radio or the network; GPS moves and return home"
                onClick={() => setStep({ kind: "boat-ardupilot" })}
              />
              <Choice icon="🚤" title="An RC boat kit" detail="ESP32 or Arduino boat — USB, Bluetooth (HC-05) or its Wi-Fi web page" onClick={() => setStep({ kind: "boat-kit" })} />
              <Choice icon="🛰" title="A ROS boat" detail="A ROS 2 boat or USV with rosbridge — over Wi-Fi" onClick={() => setStep({ kind: "boat-ros" })} />
            </div>
            <div style={{ ...hint, marginTop: 12 }}>
              🛡 The Assistant asks before every start and move, Stop always works at once, and moves stay within the limits you
              set. Keep it in sight and away from swimmers.
            </div>
            <Footer onBack={() => setStep({ kind: "channel" })} />
          </>
        )}
        {step.kind === "boat-ardupilot" && <BoatStep onBack={() => setStep({ kind: "boat" })} onDone={finish} />}
        {step.kind === "boat-kit" && <CarKitStep body="boat" onBack={() => setStep({ kind: "boat" })} onDone={finish} />}
        {step.kind === "boat-ros" && <RobotRosStep vehicle onBack={() => setStep({ kind: "boat" })} onDone={finish} />}
        {step.kind === "car-kit" && <CarKitStep onBack={() => setStep({ kind: "car" })} onDone={finish} />}
        {step.kind === "car-ros" && <RobotRosStep vehicle onBack={() => setStep({ kind: "car" })} onDone={finish} />}
        {step.kind === "car-real" && (
          <CarRealStep onBack={() => setStep({ kind: "car" })} onNeedHomeAssistant={() => setStep({ kind: "home-assistant" })} onDone={finish} />
        )}

        {step.kind === "done" && (
          <div style={{ display: "flex", flexDirection: "column", gap: 12 }}>
            <div style={{ fontSize: 15 }}>✅ {step.name} is ready.</div>
            {step.tests.length > 0 && <TryIt tests={step.tests} />}
            {step.say.length > 0 && (
              <div style={hint}>
                Try asking the Assistant:
                <ul style={{ margin: "6px 0 0", paddingLeft: 18 }}>
                  {step.say.map((s) => (
                    <li key={s} style={{ color: "var(--x-text)" }}>
                      “{s}”
                    </li>
                  ))}
                </ul>
              </div>
            )}
            <Footer>
              <button type="button" style={button} onClick={() => setStep({ kind: "channel" })}>
                Connect another
              </button>
              <button type="button" style={primary} onClick={onClose}>
                Done
              </button>
            </Footer>
          </div>
        )}
      </div>
    </div>
  );
}

// --- Channel steps ---

/** An odd API response (an error object, a newer shape) shows as nothing found, never a crash. */
const list = <T,>(v: unknown): T[] => (Array.isArray(v) ? (v as T[]) : []);

function useFound<T>(load: () => Promise<T>, deps: unknown[] = []): [T | null, () => void] {
  const [value, setValue] = useState<T | null>(null);
  const [n, setN] = useState(0);
  useEffect(() => {
    setValue(null);
    load()
      .then(setValue)
      .catch(() => setValue(null));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [n, ...deps]);
  return [value, () => setN((x) => x + 1)];
}

async function unsavedPorts(bluetooth: boolean): Promise<SerialPort[]> {
  const [ports, saved] = await Promise.all([listSerialPorts().catch(() => []), listSerialDevices().catch(() => [])]);
  const used = new Set(list<{ port: string }>(saved).map((d) => d.port.toUpperCase()));
  return list<SerialPort>(ports).filter((p) => /bluetooth/i.test(p.description) === bluetooth && !used.has(p.port.toUpperCase()));
}

function CableStep({ onBoard, onBack }: { onBoard: (port: string, label: string) => void; onBack: () => void }) {
  const [found, rescan] = useFound(async () => {
    const [ports, phones, printers] = await Promise.all([
      unsavedPorts(false),
      androidPhones()
        .then((r) => list<AndroidPhone>(r?.phones).filter((p: AndroidPhone) => !p.serial.includes(":")))
        .catch((): AndroidPhone[] => []),
      listDevicePrinters().catch((): DevicePrinterInfo[] => []),
    ]);
    return { ports: list<SerialPort>(ports), phones: list<AndroidPhone>(phones), printers: list<DevicePrinterInfo>(printers) };
  });
  return (
    <>
      <p style={{ ...hint, marginTop: 0 }}>Plug the device into this PC, then pick it below.</p>
      {!found && <div style={hint}>Looking…</div>}
      {found && (
        <div style={{ display: "flex", flexDirection: "column", gap: 8 }}>
          {found.ports.map((p) => (
            <Choice key={p.port} icon="🔧" title={p.description || p.port} detail="A board (Arduino, ESP32…) — set it up" onClick={() => onBoard(p.port, p.description || p.port)} />
          ))}
          {found.phones.map((ph) => (
            <div key={ph.serial} style={{ ...big, cursor: "default" }}>
              <span style={{ fontSize: 24, width: 32, textAlign: "center" }}>📱</span>
              <span style={{ flex: 1, fontSize: 13 }}>
                {ph.model || ph.serial}
                <span style={{ display: "block", ...hint }}>
                  {ph.state === "device" ? "Ready — nothing to set up" : "On the phone, tap Allow on the USB debugging prompt"}
                </span>
              </span>
            </div>
          ))}
          {found.printers.length > 0 && (
            <div style={hint}>🖨 Printers ready: {found.printers.map((p) => p.name).join(", ")} — nothing to set up.</div>
          )}
          {found.ports.length === 0 && found.phones.length === 0 && (
            <div style={hint}>
              Nothing new found. Check the cable, install the board's USB driver if it needs one, and for a phone turn on
              USB debugging in Developer options.
            </div>
          )}
        </div>
      )}
      <Footer onBack={onBack}>
        <button type="button" style={button} onClick={rescan}>
          Look again
        </button>
      </Footer>
    </>
  );
}

function btIcon(category: BluetoothDeviceInfo["category"]): string {
  if (category === "audio") return "🎧";
  if (category === "phone") return "📱";
  if (category === "tv") return "📺";
  if (category === "computer") return "💻";
  return "🔵";
}

function BluetoothStep({
  onBoard,
  onDevice,
  onSensor,
  onBack,
}: {
  onBoard: (port: string, label: string) => void;
  onDevice: (d: BluetoothDeviceInfo) => void;
  onSensor: (d: BleNearby) => void;
  onBack: () => void;
}) {
  const [ports] = useFound(() => unsavedPorts(true));
  const [classic, setClassic] = useState<BluetoothDeviceInfo[] | null>(null);
  const [nearby, setNearby] = useState<BleNearby[] | null>(null);
  const [scanning, setScanning] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function scan() {
    setScanning(true);
    setError(null);
    try {
      const [classicRes, bleRes] = await Promise.all([
        scanBluetoothDevices().catch((): BluetoothDeviceInfo[] => []),
        scanBle().catch((): BleNearby[] => []),
      ]);
      setClassic(list<BluetoothDeviceInfo>(classicRes));
      setNearby(list<BleNearby>(bleRes));
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setScanning(false);
    }
  }
  useEffect(() => {
    void scan();
  }, []);
  const classicAddrs = new Set((classic ?? []).map((d) => d.address.toUpperCase()).filter(Boolean));
  const namedBle = (nearby ?? [])
    .filter((d) => d.name?.trim() && !classicAddrs.has(d.address.toUpperCase()))
    .sort((a, b) => (b.rssi ?? -999) - (a.rssi ?? -999));

  return (
    <>
      <p style={{ ...hint, marginTop: 0 }}>Turn the device on and keep it close to this PC (phones, headsets, speakers, boards, sensors).</p>
      <div style={{ display: "flex", flexDirection: "column", gap: 8 }}>
        {(ports ?? []).map((p) => (
          <Choice key={p.port} icon="🔧" title={p.description || p.port} detail="A paired Bluetooth board (HC-05…) — set it up" onClick={() => onBoard(p.port, p.description || p.port)} />
        ))}
        {scanning && <div style={hint}>Searching for Bluetooth devices nearby…</div>}
        {(classic ?? []).map((d) => (
          <Choice
            key={d.id}
            icon={btIcon(d.category)}
            title={d.name}
            detail={`${d.connected ? "Connected" : d.paired ? "Paired" : "Nearby"} · ${d.protocol === "classic" ? "Bluetooth" : "BLE"}${d.address ? ` · ${d.address}` : ""}`}
            onClick={() => onDevice(d)}
          />
        ))}
        {namedBle.map((d) => (
          <Choice key={d.address} icon="🌡" title={d.name} detail={`BLE sensor (${signal(d.rssi)})`} onClick={() => onSensor(d)} />
        ))}
        {!scanning && classic && nearby && classic.length === 0 && namedBle.length === 0 && (ports ?? []).length === 0 && (
          <div style={hint}>
            Nothing found. Make sure Bluetooth is turned on for both your PC and the other device.
          </div>
        )}
        {error && <div style={{ color: "var(--x-danger)", fontSize: 12 }}>{error}</div>}
      </div>
      <Footer onBack={onBack}>
        <button type="button" style={button} disabled={scanning} onClick={() => void scan()}>
          Search again
        </button>
      </Footer>
    </>
  );
}

function BluetoothDeviceStep({
  device,
  onBack,
  onChanged,
}: {
  device: BluetoothDeviceInfo;
  onBack: () => void;
  onChanged: () => void;
}) {
  const [paired, setPaired] = useState(device.paired);
  const [busy, setBusy] = useState(false);
  const [status, setStatus] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  async function doPair() {
    setBusy(true);
    setError(null);
    setStatus(null);
    try {
      const res = await pairBluetoothDevice(device.id);
      setPaired(res.paired);
      setStatus(res.paired ? `Paired with ${res.name}.` : `Pairing status: ${res.status}`);
      onChanged();
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(false);
    }
  }

  async function doUnpair() {
    setBusy(true);
    setError(null);
    setStatus(null);
    try {
      const res = await unpairBluetoothDevice(device.id);
      setPaired(false);
      setStatus(`Unpaired ${res.name} (${res.status}).`);
      onChanged();
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(false);
    }
  }

  async function doUseAudio() {
    setBusy(true);
    setError(null);
    setStatus(null);
    try {
      const res = await setDefaultAudioOutput(device.name);
      setStatus(`Audio output switched to ${res.name}.`);
      onChanged();
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(false);
    }
  }

  async function doSendFile() {
    const file = await window.xone.selectFile();
    if (!file) return;
    setBusy(true);
    setError(null);
    setStatus(null);
    try {
      const msg = await sendBluetoothFile(file);
      setStatus(msg);
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(false);
    }
  }

  async function doReceiveFile() {
    setBusy(true);
    setError(null);
    setStatus(null);
    try {
      const msg = await receiveBluetoothFile();
      setStatus(msg);
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(false);
    }
  }

  return (
    <div style={{ display: "flex", flexDirection: "column", gap: 10 }}>
      <div style={{ display: "flex", alignItems: "center", gap: 10 }}>
        <span style={{ fontSize: 28 }}>{btIcon(device.category)}</span>
        <div>
          <div style={{ fontWeight: 600, fontSize: 15 }}>{device.name}</div>
          <div style={hint}>
            {paired ? "Paired" : "Not paired"} · {device.protocol === "classic" ? "Bluetooth Classic" : "Bluetooth LE"}
            {device.address ? ` · ${device.address}` : ""}
          </div>
        </div>
      </div>

      <div style={{ display: "flex", gap: 8, flexWrap: "wrap" }}>
        {!paired ? (
          <button type="button" style={primary} disabled={busy} onClick={() => void doPair()}>
            {busy ? "Pairing…" : "Pair device"}
          </button>
        ) : (
          <>
            {device.category === "audio" && (
              <button type="button" style={primary} disabled={busy} onClick={() => void doUseAudio()}>
                Use as Audio Output
              </button>
            )}
            {(device.category === "phone" || device.category === "computer" || device.category === "other") && (
              <>
                <button type="button" style={primary} disabled={busy} onClick={() => void doSendFile()}>
                  Send a file…
                </button>
                <button type="button" style={button} disabled={busy} onClick={() => void doReceiveFile()}>
                  Receive a file
                </button>
              </>
            )}
            <button type="button" style={button} disabled={busy} onClick={() => void doUnpair()}>
              Unpair
            </button>
          </>
        )}
      </div>

      {status && <div style={{ fontSize: 12, color: "var(--x-success)" }}>{status}</div>}
      {error && <div style={{ fontSize: 12, color: "var(--x-danger)" }}>{error}</div>}
      <Footer onBack={onBack} />
    </div>
  );
}

function BleSensorStep({ device, onBack, onDone }: { device: BleNearby; onBack: () => void; onDone: OnDone }) {
  const [name, setName] = useState(device.name || "Sensor");
  const [values, setValues] = useState<Record<string, boolean>>({ Temperature: true, Humidity: true, Battery: true });
  const [error, setError] = useState<string | null>(null);

  async function save() {
    setError(null);
    const text = READING_PRESETS.filter((p) => values[p.label]).map((p) => p.text).join(", ");
    try {
      const saved = await saveBleDevice({ name: name.trim(), address: device.address, characteristic: "", commands: {}, risk: "low", with_response: true, readings: parseReadings(text) });
      const first = READING_PRESETS.find((p) => values[p.label] && p.label !== "Battery") ?? READING_PRESETS[0];
      onDone(name.trim(), [`what's the ${first.label.toLowerCase()} on ${name.trim()}?`], [
        { label: "Read now", run: async () => (await readBleSensors(saved.id)).text },
      ]);
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    }
  }

  return (
    <div style={{ display: "flex", flexDirection: "column", gap: 14 }}>
      <Field label="Name" help="e.g. Bedroom thermometer">
        <input style={input} value={name} onChange={(e) => setName(e.target.value)} autoFocus />
      </Field>
      <div style={{ fontSize: 13 }}>
        What does it measure?
        <div style={{ display: "flex", gap: 14, marginTop: 6 }}>
          {READING_PRESETS.map((p) => (
            <label key={p.label} style={{ display: "flex", gap: 6, alignItems: "center", cursor: "pointer" }}>
              <input type="checkbox" checked={!!values[p.label]} onChange={(e) => setValues({ ...values, [p.label]: e.target.checked })} />
              {p.label}
            </label>
          ))}
        </div>
        <div style={{ ...hint, marginTop: 6 }}>
          Works with sensors that use the standard Bluetooth values. Others can be set up by hand in the Smart Home app.
        </div>
      </div>
      {error && <div style={{ color: "var(--x-danger)", fontSize: 12 }}>{error}</div>}
      <Footer onBack={onBack}>
        <button type="button" style={primary} disabled={!name.trim() || !Object.values(values).some(Boolean)} onClick={() => void save()}>
          Save
        </button>
      </Footer>
    </div>
  );
}

function PlugStep({ onBack, onDone }: { onBack: () => void; onDone: OnDone }) {
  const [config, setConfig] = useState<Awaited<ReturnType<typeof getSmartHomeConfig>> | null>(null);
  const [broker, setBroker] = useState("");
  const [user, setUser] = useState("");
  const [pass, setPass] = useState("");
  const [topic, setTopic] = useState("");
  const [topicDraft, setTopicDraft] = useState("");
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    getSmartHomeConfig()
      .then(setConfig)
      .catch((err) => setError(err instanceof Error ? err.message : String(err)));
  }, []);

  if (!config) return <div style={hint}>{error ?? "Loading…"}</div>;

  if (!config.mqtt_configured) {
    return (
      <div style={{ display: "flex", flexDirection: "column", gap: 12 }}>
        <p style={{ ...hint, margin: 0 }}>
          Smart plugs with Tasmota talk through an “MQTT broker” — a small program on your network (often
          Mosquitto, or the one inside Home Assistant). Enter its address once.
        </p>
        <Field label="Broker address" help="Its IP address, e.g. 192.168.1.20">
          <input style={input} value={broker} onChange={(e) => setBroker(e.target.value)} autoFocus />
        </Field>
        <div style={{ display: "flex", gap: 8 }}>
          <Field label="Username (if any)">
            <input style={input} value={user} onChange={(e) => setUser(e.target.value)} />
          </Field>
          <Field label="Password (if any)">
            <input style={input} type="password" value={pass} onChange={(e) => setPass(e.target.value)} />
          </Field>
        </div>
        {error && <div style={{ color: "var(--x-danger)", fontSize: 12 }}>{error}</div>}
        <Footer onBack={onBack}>
          <button
            type="button"
            style={primary}
            disabled={!broker.trim()}
            onClick={() =>
              void saveSmartHomeConfig({
                ha_url: config.ha_url,
                ha_token: null, // keep
                mqtt_host: broker.trim(),
                mqtt_port: 1883,
                mqtt_username: user.trim(),
                mqtt_password: pass.trim() ? pass.trim() : null,
              })
                .then(setConfig)
                .catch((err) => setError(err instanceof Error ? err.message : String(err)))
            }
          >
            Next
          </button>
        </Footer>
      </div>
    );
  }

  const clean = topic.trim();
  if (!clean) {
    return (
      <div style={{ display: "flex", flexDirection: "column", gap: 12 }}>
        <Field
          label="The plug's topic"
          help="Open the plug's web page → Configuration → MQTT → “Topic” (looks like tasmota_A1B2C3), and type it here."
        >
          <input
            style={input}
            placeholder="tasmota_A1B2C3"
            value={topicDraft}
            onChange={(e) => setTopicDraft(e.target.value)}
            onKeyDown={(e) => e.key === "Enter" && setTopic(topicDraft)}
            autoFocus
          />
        </Field>
        <Footer onBack={onBack}>
          <button type="button" style={primary} disabled={!topicDraft.trim()} onClick={() => setTopic(topicDraft)}>
            Next
          </button>
        </Footer>
      </div>
    );
  }

  return (
    <DescribeDevice
      defaultName={clean.replace(/^tasmota_/i, "Plug ")}
      sendsLabel="sends"
      presetCommands={() => ({ on: "ON", off: "OFF", toggle: "TOGGLE" })}
      onBack={() => setTopic("")}
      onSave={async (name, commands, autonomous) => {
        const saved = await saveMqttDevice({ name, topic: `cmnd/${clean}/POWER`, commands, risk: autonomous ? "low" : "ask", retain: false });
        onDone(name, [`turn on ${name}`, `turn off ${name}`], commandTests(commands, (c) => sendMqttDeviceCommand(saved.id, c)));
      }}
    />
  );
}

function HomeAssistantStep({ onBack, onDone }: { onBack: () => void; onDone: OnDone }) {
  const [url, setUrl] = useState("http://homeassistant.local:8123");
  const [token, setToken] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  async function save() {
    setBusy(true);
    setError(null);
    try {
      const current = await getSmartHomeConfig();
      const saved = await saveSmartHomeConfig({
        ha_url: url.trim(),
        ha_token: token.trim(),
        mqtt_host: current.mqtt_host,
        mqtt_port: current.mqtt_port || 1883,
        mqtt_username: current.mqtt_username,
        mqtt_password: null, // keep
      });
      if (!saved.ha_configured) throw new Error("Home Assistant wasn't saved. Check the address and the token.");
      onDone("Home Assistant", ["turn on the living room lights", "what's the temperature at home?"]);
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(false);
    }
  }

  return (
    <div style={{ display: "flex", flexDirection: "column", gap: 12 }}>
      <Field label="Home Assistant address" help="The address you open it with in a browser.">
        <input style={input} value={url} onChange={(e) => setUrl(e.target.value)} />
      </Field>
      <Field
        label="Access token"
        help="In Home Assistant: your profile (bottom left) → Security → Long-lived access tokens → Create token. Copy it here."
      >
        <input style={input} type="password" value={token} onChange={(e) => setToken(e.target.value)} autoFocus />
      </Field>
      {error && <div style={{ color: "var(--x-danger)", fontSize: 12 }}>{error}</div>}
      <Footer onBack={onBack}>
        <button type="button" style={primary} disabled={busy || !url.trim() || !token.trim()} onClick={() => void save()}>
          {busy ? "Connecting…" : "Connect"}
        </button>
      </Footer>
    </div>
  );
}

function RemoteStep({ onBack, onDone }: { onBack: () => void; onDone: OnDone }) {
  const [name, setName] = useState("");
  const [host, setHost] = useState("");
  const [user, setUser] = useState("");
  const [status, setStatus] = useState<{ text: string; ok?: boolean } | null>(null);
  const [busy, setBusy] = useState(false);
  /** Once saved, the button only checks again (no duplicate entries). */
  const [savedId, setSavedId] = useState<string | null>(null);

  async function save() {
    setBusy(true);
    setStatus({ text: "Checking the connection…" });
    try {
      const id = savedId ?? (await saveWorkstation({ name: name.trim(), host: host.trim(), username: user.trim() })).id;
      setSavedId(id);
      const probe = await probeWorkstation(id).catch(() => null);
      if (probe?.reachable) {
        onDone(name.trim(), [`check the disk space on ${name.trim()}`]);
      } else {
        setStatus({
          ok: false,
          text: "Saved, but XMANDE couldn't log in yet. This PC needs an SSH key that the other computer accepts — ask whoever set it up, then use “Check” in Actuators.",
        });
      }
    } catch (err) {
      setStatus({ ok: false, text: err instanceof Error ? err.message : String(err) });
    } finally {
      setBusy(false);
    }
  }

  return (
    <div style={{ display: "flex", flexDirection: "column", gap: 12 }}>
      <Field label="Name" help="e.g. Raspberry Pi, Office server">
        <input style={input} value={name} onChange={(e) => setName(e.target.value)} autoFocus />
      </Field>
      <Field label="Address" help="Its IP address or name on the network, e.g. 192.168.1.60">
        <input style={input} value={host} disabled={!!savedId} onChange={(e) => setHost(e.target.value)} />
      </Field>
      <Field label="Username on that computer" help="e.g. pi">
        <input style={input} value={user} onChange={(e) => setUser(e.target.value)} />
      </Field>
      {status && <div style={{ fontSize: 12, color: status.ok === false ? "var(--x-warn)" : "var(--x-text-2)", lineHeight: 1.5 }}>{status.text}</div>}
      <Footer onBack={onBack}>
        <button type="button" style={primary} disabled={busy || !name.trim() || !host.trim() || !user.trim()} onClick={() => void save()}>
          {busy ? "Connecting…" : savedId ? "Check again" : "Connect"}
        </button>
      </Footer>
    </div>
  );
}

function signal(rssi: number | null): string {
  if (rssi == null) return "signal unknown";
  return rssi >= -60 ? "very close" : rssi >= -75 ? "close" : "far away";
}

function TryIt({ tests }: { tests: Test[] }) {
  const [result, setResult] = useState<{ text: string; error?: boolean } | null>(null);
  const [busy, setBusy] = useState(false);
  return (
    <div style={{ display: "flex", flexDirection: "column", gap: 6 }}>
      <div style={{ display: "flex", gap: 8, alignItems: "center", flexWrap: "wrap" }}>
        <span style={{ fontSize: 13 }}>Try it now:</span>
        {tests.map((t) => (
          <button
            key={t.label}
            type="button"
            style={button}
            disabled={busy}
            onClick={() => {
              setBusy(true);
              setResult({ text: "…" });
              t.run()
                .then((text) => setResult({ text }))
                .catch((err) => setResult({ text: err instanceof Error ? err.message : String(err), error: true }))
                .finally(() => setBusy(false));
            }}
          >
            {t.label}
          </button>
        ))}
      </div>
      {result && (
        <div style={{ fontSize: 12, color: result.error ? "var(--x-danger)" : "var(--x-success)", lineHeight: 1.5 }}>
          {result.text}
          {result.error && " — check that it's switched on and connected, then try again. You can change its settings in the Smart Home app."}
        </div>
      )}
    </div>
  );
}

// --- Robots ---

/** "/robot/stand_up" -> "stand_up": a short action name from a ROS service. */
const serviceAction = (service: string) => service.split("/").filter(Boolean).pop()?.replace(/[^A-Za-z0-9_-]+/g, "_").toLowerCase() || "action";
const NO_ARGS_SERVICES = /(^|\/)(std_srvs\/(srv\/)?(Trigger|Empty))$/;

function robotTests(robot: Robot, first?: string): Test[] {
  const tests: Test[] = [];
  if (first) tests.push({ label: actionLabel(first).replace(/^./, (c) => c.toUpperCase()), run: () => runRobotAction(robot.id, first) });
  tests.push({ label: "■ Stop", run: () => stopRobot(robot.id) });
  return tests;
}

function RobotRosStep({ onBack, onDone, vehicle = false }: { onBack: () => void; onDone: OnDone; vehicle?: boolean }) {
  const [address, setAddress] = useState("");
  const [found, setFound] = useState<RosProbe | null>(null);
  const [walkTopic, setWalkTopic] = useState("");
  const [services, setServices] = useState<Record<string, boolean>>({});
  const [name, setName] = useState(vehicle ? "Rover" : "My robot");
  const [speed, setSpeed] = useState(0.2);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  async function probe() {
    setBusy(true);
    setError(null);
    try {
      const res = await probeRos(address.trim());
      setFound(res);
      const twist = list<{ name: string; type: string }>(res.topics).find((t) => /\/Twist$/.test(t.type) && /cmd_vel/.test(t.name)) ??
        list<{ name: string; type: string }>(res.topics).find((t) => /\/Twist$/.test(t.type));
      setWalkTopic(twist?.name ?? "");
      setServices(Object.fromEntries(list<{ name: string; type: string }>(res.services).filter((s) => NO_ARGS_SERVICES.test(s.type)).map((s) => [s.name, true])));
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(false);
    }
  }

  async function save() {
    if (!found) return;
    setBusy(true);
    setError(null);
    try {
      const actions: Record<string, RobotAction> = {};
      const twist = found.topics.find((t) => t.name === walkTopic);
      if (twist) Object.assign(actions, walkActions(twist.name, twist.type, speed, 0.6));
      for (const svc of found.services.filter((s) => services[s.name])) {
        actions[serviceAction(svc.name)] = { type: "service", service: svc.name, srv_type: svc.type };
      }
      const robot = await saveRobot({ name: name.trim(), kind: "ros2", url: found.url, max_speed: speed, max_turn: 0.6, actions });
      const first = Object.keys(actions).find((a) => !a.startsWith("walk") && !a.startsWith("turn")) ?? Object.keys(actions)[0];
      onDone(robot.name, first ? [`make ${robot.name} ${actionLabel(first)}`, `stop ${robot.name}`] : [`stop ${robot.name}`], robotTests(robot, first));
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(false);
    }
  }

  if (!found) {
    return (
      <div style={{ display: "flex", flexDirection: "column", gap: 12 }}>
        <Field label="The robot's address" help="Its IP address on your Wi-Fi, e.g. 192.168.1.50 (the robot's app or router shows it).">
          <input style={input} value={address} onChange={(e) => setAddress(e.target.value)} onKeyDown={(e) => e.key === "Enter" && void probe()} autoFocus />
        </Field>
        <div style={hint}>
          On the robot, rosbridge must be running:
          <code style={{ display: "block", marginTop: 4, color: "var(--x-text)" }}>ros2 launch rosbridge_server rosbridge_websocket_launch.xml</code>
        </div>
        {error && <div style={{ color: "var(--x-danger)", fontSize: 12 }}>{error}</div>}
        <Footer onBack={onBack}>
          <button type="button" style={primary} disabled={busy || !address.trim()} onClick={() => void probe()}>
            {busy ? "Connecting…" : "Connect"}
          </button>
        </Footer>
      </div>
    );
  }

  const twists = found.topics.filter((t) => /\/Twist(Stamped)?$/.test(t.type));
  const simple = found.services.filter((s) => NO_ARGS_SERVICES.test(s.type));
  return (
    <div style={{ display: "flex", flexDirection: "column", gap: 14 }}>
      <div style={{ fontSize: 13, color: "var(--x-success)" }}>✓ Connected — the robot offers {found.topics.length} topics and {found.services.length} services.</div>
      <Field label="Name" help="e.g. Robo, G1">
        <input style={input} value={name} onChange={(e) => setName(e.target.value)} />
      </Field>
      <div style={{ display: "flex", flexDirection: "column", gap: 6, fontSize: 13 }}>
        <span>{vehicle ? "Driving" : "Walking"}</span>
        {twists.length === 0 ? (
          <span style={hint}>No {vehicle ? "driving" : "walking"} command (Twist topic) found — it can still do the actions below.</span>
        ) : (
          <>
            <select style={input} value={walkTopic} onChange={(e) => setWalkTopic(e.target.value)}>
              <option value="">{vehicle ? "Don't let it drive" : "Don't let it walk"}</option>
              {twists.map((t) => (
                <option key={t.name} value={t.name}>
                  {t.name}
                </option>
              ))}
            </select>
            {walkTopic && (
              <span style={{ display: "flex", gap: 14 }}>
                {[
                  [0.2, "Slow (0.2 m/s)"],
                  [0.4, "Normal (0.4 m/s)"],
                ].map(([v, label]) => (
                  <label key={String(v)} style={{ display: "flex", gap: 6, alignItems: "center", cursor: "pointer" }}>
                    <input type="radio" checked={speed === v} onChange={() => setSpeed(Number(v))} />
                    {label}
                  </label>
                ))}
              </span>
            )}
          </>
        )}
      </div>
      {simple.length > 0 && (
        <div style={{ display: "flex", flexDirection: "column", gap: 4, fontSize: 13 }}>
          <span>Actions it can do</span>
          {simple.map((s) => (
            <label key={s.name} style={{ display: "flex", gap: 8, alignItems: "center", cursor: "pointer" }}>
              <input type="checkbox" checked={!!services[s.name]} onChange={(e) => setServices({ ...services, [s.name]: e.target.checked })} />
              {actionLabel(serviceAction(s.name))} <span style={hint}>{s.name}</span>
            </label>
          ))}
        </div>
      )}
      <div style={hint}>Other commands (with parameters) can be added later in the Smart Home app → Robots.</div>
      {error && <div style={{ color: "var(--x-danger)", fontSize: 12 }}>{error}</div>}
      <Footer onBack={() => setFound(null)}>
        <button type="button" style={primary} disabled={busy || !name.trim() || (!walkTopic && !Object.values(services).some(Boolean))} onClick={() => void save()}>
          {busy ? "Saving…" : "Save"}
        </button>
      </Footer>
    </div>
  );
}

function RobotServoStep({ onBack, onDone }: { onBack: () => void; onDone: OnDone }) {
  const [ports] = useFound(async () => {
    const [all, saved] = await Promise.all([listSerialPorts().catch(() => []), listSerialDevices().catch(() => [])]);
    const used = new Set(list<{ port: string }>(saved).map((d) => d.port.toUpperCase()));
    return list<SerialPort>(all).filter((p) => !used.has(p.port.toUpperCase()));
  });
  const [port, setPort] = useState("");
  const [protocol, setProtocol] = useState<ServoProtocol | null>(null);
  const [servos, setServos] = useState<number[] | null>(null);
  const [baud, setBaud] = useState<number | undefined>(undefined);
  const [name, setName] = useState("Robo");
  const [robot, setRobot] = useState<Robot | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  async function find() {
    if (!protocol) return;
    setBusy(true);
    setError(null);
    try {
      const res = await scanServos(port, protocol);
      setBaud(res.baud_rate);
      setServos(list<{ id: number }>(res.servos).map((s) => s.id));
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(false);
    }
  }

  async function save() {
    if (!protocol || !servos) return;
    setBusy(true);
    setError(null);
    try {
      setRobot(await saveRobot({ name: name.trim(), kind: "servo", port, protocol, baud_rate: baud, servos, actions: {} }));
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(false);
    }
  }

  if (robot) {
    const names = Object.keys(robot.actions);
    return (
      <>
        <p style={{ ...hint, marginTop: 0 }}>
          Now teach {robot.name} some poses — e.g. <i>stand</i>, <i>arm up</i>, <i>arm down</i> — then make a motion like{" "}
          <i>wave</i> from them.
        </p>
        <RobotTeach robot={robot} onChange={setRobot} />
        <Footer>
          <button
            type="button"
            style={primary}
            onClick={() =>
              onDone(robot.name, names.length ? [`make ${robot.name} ${actionLabel(names[names.length - 1])}`, `stop ${robot.name}`] : [], robotTests(robot, names[names.length - 1]))
            }
          >
            Finish
          </button>
        </Footer>
      </>
    );
  }

  if (!port || !protocol) {
    return (
      <div style={{ display: "flex", flexDirection: "column", gap: 12 }}>
        <span style={{ fontSize: 13 }}>Which port is the servo controller on?</span>
        {!ports && <div style={hint}>Looking…</div>}
        {ports && ports.length === 0 && <div style={hint}>No free port found. Plug the controller in (and switch the robot on), then go back and try again.</div>}
        <div style={{ display: "flex", gap: 6, flexWrap: "wrap" }}>
          {(ports ?? []).map((p) => (
            <button key={p.port} type="button" style={{ ...button, background: port === p.port ? "#8ab4f8" : "var(--x-l4)", color: port === p.port ? "#202124" : "var(--x-text)" }} onClick={() => setPort(p.port)}>
              {p.description || p.port}
            </button>
          ))}
        </div>
        {port && (
          <>
            <span style={{ fontSize: 13 }}>What kind of servos does it have?</span>
            <div style={{ display: "flex", flexDirection: "column", gap: 8 }}>
              {SERVO_TYPES.map((t) => (
                <Choice key={t.id} icon="⚙️" title={t.title} detail={t.detail} onClick={() => setProtocol(t.id)} />
              ))}
            </div>
          </>
        )}
        <Footer onBack={onBack} />
      </div>
    );
  }

  return (
    <div style={{ display: "flex", flexDirection: "column", gap: 12 }}>
      <div style={hint}>
        {SERVO_TYPES.find((t) => t.id === protocol)?.title} on {port}. Switch the robot's power on, then find its servos.
      </div>
      {servos === null ? (
        <Footer onBack={() => setProtocol(null)}>
          <button type="button" style={primary} disabled={busy} onClick={() => void find()}>
            {busy ? "Searching…" : "Find servos"}
          </button>
        </Footer>
      ) : servos.length === 0 ? (
        <>
          <div style={{ fontSize: 13, color: "var(--x-warn)" }}>
            No servo answered. Check the robot's power (servos need their own battery or adapter), that you picked the right
            servo type, and the cable.
          </div>
          <Footer onBack={() => setProtocol(null)}>
            <button type="button" style={primary} disabled={busy} onClick={() => void find()}>
              Search again
            </button>
          </Footer>
        </>
      ) : (
        <>
          <div style={{ fontSize: 13, color: "var(--x-success)" }}>
            ✓ Found {servos.length} servo{servos.length === 1 ? "" : "s"} (number {servos.join(", ")}).
          </div>
          <Field label="Name" help="What you'll call it, e.g. “make Robo wave”.">
            <input style={input} value={name} onChange={(e) => setName(e.target.value)} autoFocus />
          </Field>
          <Footer onBack={() => setServos(null)}>
            <button type="button" style={primary} disabled={busy || !name.trim()} onClick={() => void save()}>
              Next: teach poses
            </button>
          </Footer>
        </>
      )}
      {error && <div style={{ color: "var(--x-danger)", fontSize: 12 }}>{error}</div>}
    </div>
  );
}

// --- Cars ---

function CarKitStep({ onBack, onDone, body = "car" }: { onBack: () => void; onDone: OnDone; body?: "car" | "boat" }) {
  const [ports] = useFound(async () => list<SerialPort>(await listSerialPorts().catch(() => [])));
  const [link, setLink] = useState<"serial" | "http" | null>(null);
  const [port, setPort] = useState("");
  const [url, setUrl] = useState("http://192.168.4.1/?State={cmd}");
  const [commands, setCommands] = useState("forward=F, backward=B, left=L, right=R, stop=S");
  const [driveS, setDriveS] = useState(1);
  const [name, setName] = useState(body === "boat" ? "Boat" : "Rover");
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  if (!link) {
    return (
      <>
        <p style={{ margin: "0 0 12px", fontSize: 14 }}>How does it connect?</p>
        <div style={{ display: "flex", flexDirection: "column", gap: 8 }}>
          <Choice icon="🔌" title="USB cable or Bluetooth (HC-05/HC-06)" detail="Pair a Bluetooth module in Windows first; it shows up as a COM port" onClick={() => setLink("serial")} />
          <Choice icon="📶" title="Its Wi-Fi web page (ESP32)" detail={`Join the ${body}'s Wi-Fi (or put both on your Wi-Fi), then give its address`} onClick={() => setLink("http")} />
        </div>
        <Footer onBack={onBack} />
      </>
    );
  }

  async function save() {
    setBusy(true);
    setError(null);
    try {
      const parsed = Object.fromEntries(
        commands
          .split(/[\n,]/)
          .map((p) => p.split("="))
          .filter((p) => p.length >= 2 && p[0].trim())
          .map(([k, ...v]) => [k.trim().toLowerCase(), v.join("=").trim()]),
      );
      const robot = await saveRobot({
        name: name.trim(),
        kind: "car",
        body,
        link: link!,
        ...(link === "serial" ? { port, baud_rate: 9600 } : { url: url.trim() }),
        commands: parsed,
        drive_s: driveS,
      });
      const go = body === "boat" ? "move" : "drive";
      onDone(robot.name, [`${go} ${robot.name} forward`, `turn ${robot.name} left`, `stop ${robot.name}`], robotTests(robot, "forward"));
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(false);
    }
  }

  return (
    <div style={{ display: "flex", flexDirection: "column", gap: 12 }}>
      {link === "serial" ? (
        <div style={{ display: "flex", flexDirection: "column", gap: 6, fontSize: 13 }}>
          <span>Which port?</span>
          {!ports && <span style={hint}>Looking…</span>}
          {ports && ports.length === 0 && <span style={hint}>No COM port found. Plug in the car or pair its Bluetooth module in Windows Settings.</span>}
          <div style={{ display: "flex", gap: 6, flexWrap: "wrap" }}>
            {(ports ?? []).map((p) => (
              <button key={p.port} type="button" style={{ ...button, background: port === p.port ? "#8ab4f8" : "var(--x-l4)", color: port === p.port ? "#202124" : "var(--x-text)" }} onClick={() => setPort(p.port)}>
                {p.description || p.port}
              </button>
            ))}
          </div>
        </div>
      ) : (
        <Field label="The car's address" help="{cmd} is replaced by each command. Most ESP32 car sketches use http://192.168.4.1/?State={cmd} on the car's own Wi-Fi.">
          <input style={input} value={url} onChange={(e) => setUrl(e.target.value)} />
        </Field>
      )}
      <Field label="Commands" help="What the car understands. Most kits and Bluetooth RC car apps use these letters; add more like horn=V.">
        <input style={input} value={commands} onChange={(e) => setCommands(e.target.value)} />
      </Field>
      <div style={{ display: "flex", gap: 14, fontSize: 13, alignItems: "center", flexWrap: "wrap" }}>
        <span>Each move lasts</span>
        {[0.5, 1, 2].map((v) => (
          <label key={v} style={{ display: "flex", gap: 6, alignItems: "center", cursor: "pointer" }}>
            <input type="radio" checked={driveS === v} onChange={() => setDriveS(v)} />
            {v} s
          </label>
        ))}
        <span style={hint}>then it stops by itself</span>
      </div>
      <Field label="Name">
        <input style={input} value={name} onChange={(e) => setName(e.target.value)} />
      </Field>
      {error && <div style={{ color: "var(--x-danger)", fontSize: 12 }}>{error}</div>}
      <Footer onBack={() => setLink(null)}>
        <button type="button" style={primary} disabled={busy || !name.trim() || (link === "serial" ? !port : !url.trim())} onClick={() => void save()}>
          {busy ? "Saving…" : "Save"}
        </button>
      </Footer>
    </div>
  );
}

function CarRealStep({ onBack, onNeedHomeAssistant, onDone }: { onBack: () => void; onNeedHomeAssistant: () => void; onDone: OnDone }) {
  const [state, setState] = useState<{ kind: "loading" } | { kind: "no-ha" } | { kind: "error"; text: string } | { kind: "ready"; cars: CarCandidate[] }>({ kind: "loading" });
  const [picked, setPicked] = useState<CarCandidate | null>(null);
  const [ticked, setTicked] = useState<Record<string, boolean>>({});
  const [name, setName] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [n, setN] = useState(0);

  useEffect(() => {
    setState({ kind: "loading" });
    getSmartHomeConfig()
      .then(async (cfg) => (cfg.ha_configured ? setState({ kind: "ready", cars: list<CarCandidate>(await carCandidates()) }) : setState({ kind: "no-ha" })))
      .catch((err) => setState({ kind: "error", text: err instanceof Error ? err.message : String(err) }));
  }, [n]);

  async function save() {
    if (!picked) return;
    setError(null);
    try {
      const car = await saveCar(name.trim(), picked.entities.map((e) => e.entity_id).filter((e) => ticked[e]));
      const tests: Test[] = [{ label: "Status", run: async () => (await carStatus(car.id)).text }];
      if (car.actions.lock) tests.push({ label: "🔒 Lock", run: () => carAction(car.id, "lock") });
      onDone(car.name, [`is ${car.name} locked?`, `how much battery does ${car.name} have?`], tests);
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    }
  }

  if (state.kind === "loading") return <div style={hint}>Looking in Home Assistant…</div>;
  if (state.kind === "no-ha") {
    return (
      <>
        <p style={{ ...hint, marginTop: 0 }}>
          XMANDE reaches your car through Home Assistant, which has integrations for most car brands. Connect Home Assistant
          first.
        </p>
        <Footer onBack={onBack}>
          <button type="button" style={primary} onClick={onNeedHomeAssistant}>
            Connect Home Assistant
          </button>
        </Footer>
      </>
    );
  }
  if (state.kind === "error") {
    return (
      <>
        <div style={{ color: "var(--x-danger)", fontSize: 12 }}>{state.text}</div>
        <Footer onBack={onBack}>
          <button type="button" style={button} onClick={() => setN(n + 1)}>
            Try again
          </button>
        </Footer>
      </>
    );
  }

  if (!picked) {
    return (
      <>
        {state.cars.length === 0 ? (
          <div style={{ ...hint, display: "flex", flexDirection: "column", gap: 6 }}>
            <span>No car found in Home Assistant yet. To add it:</span>
            <ol style={{ margin: 0, paddingLeft: 18 }}>
              <li>In Home Assistant, open Settings → Devices &amp; services → Add integration.</li>
              <li>Search for your car's brand (e.g. Tesla Fleet, BMW Connected Drive, Kia Uvo / Hyundai Bluelink) and sign in there.</li>
              <li>Come back here and click Look again.</li>
            </ol>
          </div>
        ) : (
          <>
            <p style={{ margin: "0 0 10px", fontSize: 14 }}>Which one is your car?</p>
            <div style={{ display: "flex", flexDirection: "column", gap: 8 }}>
              {state.cars.map((c) => (
                <Choice
                  key={c.prefix}
                  icon="🚗"
                  title={c.name}
                  detail={`${c.entities.length} things found (lock, battery, location…)`}
                  onClick={() => {
                    setPicked(c);
                    setName(c.name);
                    setTicked(Object.fromEntries(c.entities.map((e) => [e.entity_id, true])));
                  }}
                />
              ))}
            </div>
          </>
        )}
        <Footer onBack={onBack}>
          <button type="button" style={button} onClick={() => setN(n + 1)}>
            Look again
          </button>
        </Footer>
      </>
    );
  }

  return (
    <div style={{ display: "flex", flexDirection: "column", gap: 12 }}>
      <Field label="Name" help="e.g. My Tesla, Family car">
        <input style={input} value={name} onChange={(e) => setName(e.target.value)} autoFocus />
      </Field>
      <div style={{ fontSize: 13 }}>
        What belongs to this car?
        <div style={{ display: "flex", flexDirection: "column", gap: 2, marginTop: 6, maxHeight: 180, overflowY: "auto" }}>
          {picked.entities.map((e) => (
            <label key={e.entity_id} style={{ display: "flex", gap: 8, alignItems: "center", cursor: "pointer", fontSize: 12 }}>
              <input type="checkbox" checked={!!ticked[e.entity_id]} onChange={(ev) => setTicked({ ...ticked, [e.entity_id]: ev.target.checked })} />
              {e.name}
            </label>
          ))}
        </div>
      </div>
      <div style={hint}>The Assistant may lock it, run climate and charging by itself; unlocking, the trunk, horn and lights always need your click.</div>
      {error && <div style={{ color: "var(--x-danger)", fontSize: 12 }}>{error}</div>}
      <Footer onBack={() => setPicked(null)}>
        <button type="button" style={primary} disabled={!name.trim() || !Object.values(ticked).some(Boolean)} onClick={() => void save()}>
          Save
        </button>
      </Footer>
    </div>
  );
}

// --- Drones ---

function DroneStep({ onBack, onDone }: { onBack: () => void; onDone: OnDone }) {
  const [kind, setKind] = useState<"tello" | "mavlink" | null>(null);
  const [link, setLink] = useState<"radio" | "network" | null>(null);
  const [ports] = useFound(async () => list<SerialPort>(await listSerialPorts().catch(() => [])));
  const [port, setPort] = useState("");
  const [address, setAddress] = useState("udpin:0.0.0.0:14550");
  const [maxAlt, setMaxAlt] = useState(10);
  const [name, setName] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  if (!kind) {
    return (
      <>
        <p style={{ margin: "0 0 12px", fontSize: 14 }}>Which drone?</p>
        <div style={{ display: "flex", flexDirection: "column", gap: 8 }}>
          <Choice icon="🛸" title="DJI / Ryze Tello" detail="Tello or Tello EDU, over the drone's own Wi-Fi" onClick={() => { setKind("tello"); setName("Tello"); }} />
          <Choice
            icon="🛩"
            title="ArduPilot or PX4 drone"
            detail="Pixhawk and similar flight controllers — telemetry radio (USB) or the network"
            onClick={() => { setKind("mavlink"); setName("Quad"); }}
          />
        </div>
        <div style={{ ...hint, marginTop: 12 }}>
          DJI Mini, Air and Mavic drones can only be flown from DJI's own phone apps, so XMANDE can't reach them.
        </div>
        <div style={{ ...hint, marginTop: 8 }}>
          🛡 The Assistant asks before every take off and move, landing always works at once, and the drone stays below the
          height you set. Fly only where it's allowed and keep it in sight.
        </div>
        <Footer onBack={onBack} />
      </>
    );
  }

  async function save() {
    setBusy(true);
    setError(null);
    try {
      const drone = await saveDrone({
        name: name.trim(),
        kind: kind!,
        address: kind === "tello" ? "192.168.10.1" : link === "radio" ? port : address.trim(),
        baud_rate: 57600,
        max_alt_m: maxAlt,
      });
      onDone(drone.name, [`what's the battery on ${drone.name}?`, `take off ${drone.name}`, `land ${drone.name}`], [
        { label: "Check connection", run: async () => (await droneStatus(drone.id)).text },
      ]);
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(false);
    }
  }

  if (kind === "mavlink" && !link) {
    return (
      <>
        <p style={{ margin: "0 0 12px", fontSize: 14 }}>How does this PC reach the drone?</p>
        <div style={{ display: "flex", flexDirection: "column", gap: 8 }}>
          <Choice icon="📡" title="A telemetry radio on USB" detail="SiK / 3DR radio, or the flight controller's USB cable" onClick={() => setLink("radio")} />
          <Choice icon="📶" title="Over the network" detail="A companion computer, mavlink-router, or a simulator (UDP 14550)" onClick={() => setLink("network")} />
        </div>
        <Footer onBack={() => setKind(null)} />
      </>
    );
  }

  return (
    <div style={{ display: "flex", flexDirection: "column", gap: 12 }}>
      {kind === "tello" && (
        <ol style={{ ...hint, margin: 0, paddingLeft: 18 }}>
          <li>Switch the Tello on (the light blinks).</li>
          <li>Connect this PC to the Tello's Wi-Fi — it's called TELLO-XXXXXX.</li>
          <li>Save, then click “Check connection”.</li>
        </ol>
      )}
      {link === "radio" && (
        <div style={{ display: "flex", flexDirection: "column", gap: 6, fontSize: 13 }}>
          <span>Which port is the radio on?</span>
          {!ports && <span style={hint}>Looking…</span>}
          {ports && ports.length === 0 && <span style={hint}>No COM port found. Plug in the telemetry radio.</span>}
          <div style={{ display: "flex", gap: 6, flexWrap: "wrap" }}>
            {(ports ?? []).map((p) => (
              <button key={p.port} type="button" style={{ ...button, background: port === p.port ? "#8ab4f8" : "var(--x-l4)", color: port === p.port ? "#202124" : "var(--x-text)" }} onClick={() => setPort(p.port)}>
                {p.description || p.port}
              </button>
            ))}
          </div>
        </div>
      )}
      {link === "network" && (
        <Field label="Connection" help="udpin:0.0.0.0:14550 listens for a drone (or simulator) sending to this PC; tcp:192.168.1.20:5760 connects to one.">
          <input style={input} value={address} onChange={(e) => setAddress(e.target.value)} />
        </Field>
      )}
      <Field label="Name">
        <input style={input} value={name} onChange={(e) => setName(e.target.value)} />
      </Field>
      <div style={{ display: "flex", gap: 14, fontSize: 13, alignItems: "center", flexWrap: "wrap" }}>
        <span>Never higher than</span>
        {[5, 10, 30].map((v) => (
          <label key={v} style={{ display: "flex", gap: 6, alignItems: "center", cursor: "pointer" }}>
            <input type="radio" checked={maxAlt === v} onChange={() => setMaxAlt(v)} />
            {v} m
          </label>
        ))}
      </div>
      {error && <div style={{ color: "var(--x-danger)", fontSize: 12 }}>{error}</div>}
      <Footer onBack={() => (link ? setLink(null) : setKind(null))}>
        <button type="button" style={primary} disabled={busy || !name.trim() || (link === "radio" && !port)} onClick={() => void save()}>
          {busy ? "Saving…" : "Save"}
        </button>
      </Footer>
    </div>
  );
}

// --- Robot boats (ArduPilot / PX4) ---

function BoatStep({ onBack, onDone }: { onBack: () => void; onDone: OnDone }) {
  const [link, setLink] = useState<"radio" | "network" | null>(null);
  const [ports] = useFound(async () => list<SerialPort>(await listSerialPorts().catch(() => [])));
  const [port, setPort] = useState("");
  const [address, setAddress] = useState("udpin:0.0.0.0:14550");
  const [range, setRange] = useState(100);
  const [name, setName] = useState("Survey boat");
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  if (!link) {
    return (
      <>
        <p style={{ margin: "0 0 12px", fontSize: 14 }}>How does this PC reach the boat?</p>
        <div style={{ display: "flex", flexDirection: "column", gap: 8 }}>
          <Choice icon="📡" title="A telemetry radio on USB" detail="SiK / 3DR / RFD radio, or the autopilot's USB cable on the bench" onClick={() => setLink("radio")} />
          <Choice icon="📶" title="Over the network" detail="A companion computer, mavlink-router, 4G modem, or a simulator (UDP 14550)" onClick={() => setLink("network")} />
        </div>
        <Footer onBack={onBack} />
      </>
    );
  }

  async function save() {
    setBusy(true);
    setError(null);
    try {
      const boat = await saveBoat({ name: name.trim(), address: link === "radio" ? port : address.trim(), baud_rate: 57600, max_range_m: range });
      onDone(boat.name, [`where is ${boat.name}?`, `start ${boat.name} and move it forward 10 m`, `stop ${boat.name}`], [
        { label: "Check connection", run: async () => (await boatStatus(boat.id)).text },
      ]);
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(false);
    }
  }

  return (
    <div style={{ display: "flex", flexDirection: "column", gap: 12 }}>
      {link === "radio" ? (
        <div style={{ display: "flex", flexDirection: "column", gap: 6, fontSize: 13 }}>
          <span>Which port is the radio on?</span>
          {!ports && <span style={hint}>Looking…</span>}
          {ports && ports.length === 0 && <span style={hint}>No COM port found. Plug in the telemetry radio.</span>}
          <div style={{ display: "flex", gap: 6, flexWrap: "wrap" }}>
            {(ports ?? []).map((p) => (
              <button key={p.port} type="button" style={{ ...button, background: port === p.port ? "#8ab4f8" : "var(--x-l4)", color: port === p.port ? "#202124" : "var(--x-text)" }} onClick={() => setPort(p.port)}>
                {p.description || p.port}
              </button>
            ))}
          </div>
        </div>
      ) : (
        <Field label="Connection" help="udpin:0.0.0.0:14550 listens for the boat (or a simulator) sending to this PC; tcp:192.168.1.20:5760 connects to one.">
          <input style={input} value={address} onChange={(e) => setAddress(e.target.value)} />
        </Field>
      )}
      <Field label="Name">
        <input style={input} value={name} onChange={(e) => setName(e.target.value)} />
      </Field>
      <div style={{ display: "flex", gap: 14, fontSize: 13, alignItems: "center", flexWrap: "wrap" }}>
        <span>"Go to" points at most</span>
        {[50, 100, 500].map((v) => (
          <label key={v} style={{ display: "flex", gap: 6, alignItems: "center", cursor: "pointer" }}>
            <input type="radio" checked={range === v} onChange={() => setRange(v)} />
            {v} m
          </label>
        ))}
        <span style={hint}>away</span>
      </div>
      <div style={hint}>Set up the boat's fence and failsafes in Mission Planner / QGroundControl too — they keep working if the link drops.</div>
      {error && <div style={{ color: "var(--x-danger)", fontSize: 12 }}>{error}</div>}
      <Footer onBack={() => setLink(null)}>
        <button type="button" style={primary} disabled={busy || !name.trim() || (link === "radio" && !port)} onClick={() => void save()}>
          {busy ? "Saving…" : "Save"}
        </button>
      </Footer>
    </div>
  );
}

function TvCastStep({ onBack, onFound }: { onBack: () => void; onFound: (tv: CastDevice) => void }) {
  const [devices, setDevices] = useState<CastDevice[] | null>(null);
  const [error, setError] = useState<string | null>(null);

  const scan = (refresh: boolean) => {
    setDevices(null);
    setError(null);
    listCastDevices(refresh)
      .then((list) => setDevices(Array.isArray(list) ? list : []))
      .catch((err) => {
        setDevices([]);
        setError(castErrorText(err));
      });
  };

  useEffect(() => {
    scan(true);
  }, []);

  return (
    <div style={{ display: "flex", flexDirection: "column", gap: 10 }}>
      <p style={{ ...hint, margin: 0 }}>Make sure your Chromecast or Google TV is powered on and connected to the same Wi-Fi network as this PC.</p>
      {devices === null && <p style={{ ...hint, margin: 0 }}>Looking for TVs on your Wi-Fi…</p>}
      {devices !== null && devices.length === 0 && (
        <p style={{ ...hint, margin: 0 }}>No Chromecast or Google TV found yet.</p>
      )}
      {devices !== null &&
        devices.map((tv) => (
          <Choice
            key={tv.uuid}
            icon="📺"
            title={tv.name}
            detail={`${tv.model ? `${tv.model} · ` : ""}${tv.host}`}
            onClick={() => onFound(tv)}
          />
        ))}
      {error && <div style={{ color: "var(--x-danger)", fontSize: 12 }}>{error}</div>}
      <Footer onBack={onBack}>
        <button type="button" style={button} disabled={devices === null} onClick={() => scan(true)}>
          {devices === null ? "Looking…" : "↻ Look again"}
        </button>
      </Footer>
    </div>
  );
}

function WorkerShareStep({ onBack, onChanged }: { onBack: () => void; onChanged: () => void }) {
  const [status, setStatus] = useState<LocalWorkerStatus | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    getLocalWorkerStatus().then(setStatus).catch(() => setStatus(null));
  }, []);

  async function toggle() {
    setBusy(true);
    setError(null);
    try {
      const next = status?.active ? await stopLocalWorker() : await startLocalWorker();
      setStatus(next);
      onChanged();
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(false);
    }
  }

  return (
    <div style={{ display: "flex", flexDirection: "column", gap: 12 }}>
      <p style={{ ...hint, margin: 0 }}>
        Turn on Worker Mode so your phone (on the same Wi-Fi) can scan the QR code via <strong>Add Actuator</strong> and run jobs on this PC.
      </p>
      <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", padding: "10px 12px", borderRadius: 10, background: "var(--x-l4)" }}>
        <div>
          <div style={{ fontWeight: 600, fontSize: 14 }}>Act as Worker</div>
          <div style={{ fontSize: 12, color: "var(--x-text-2)" }}>
            {status?.active ? `Running at ${status.url}` : "Off"}
          </div>
        </div>
        <button type="button" style={status?.active ? button : primary} disabled={busy} onClick={() => void toggle()}>
          {busy ? "Working…" : status?.active ? "Turn Off" : "Turn On"}
        </button>
      </div>
      {status?.active && status.qr_svg_data_url && (
        <div style={{ display: "flex", flexDirection: "column", alignItems: "center", gap: 8, padding: 12, background: "#ffffff", borderRadius: 12 }}>
          <img src={status.qr_svg_data_url} alt="Worker QR Code" style={{ width: 200, height: 200 }} />
          <div style={{ fontSize: 11, color: "#333", fontFamily: "monospace", textAlign: "center" }}>
            {status.url}
          </div>
        </div>
      )}
      {error && <div style={{ color: "var(--x-danger)", fontSize: 12 }}>{error}</div>}
      <Footer onBack={onBack} />
    </div>
  );
}
