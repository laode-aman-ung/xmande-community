/**
 * Connected cars in the Actuators popup (through Home Assistant): a status line and the
 * car's remote actions. Unlock, trunk, horn and lights ask "sure?" inline first.
 */
import { type CSSProperties, useEffect, useState } from "react";
import { type Car, CAR_ACTION_LABELS, carAction, carStatus, deleteCar } from "../lib/carsApi";

const chip: CSSProperties = { background: "var(--x-l4)", border: "none", color: "var(--x-text)", borderRadius: 8, padding: "6px 10px", fontSize: 12, cursor: "pointer" };

function CarRow({ car, onChanged }: { car: Car; onChanged: () => void }) {
  const [status, setStatus] = useState<string | null>(null);
  const [confirming, setConfirming] = useState<string | null>(null);
  const [message, setMessage] = useState<{ text: string; error?: boolean } | null>(null);

  const load = () =>
    carStatus(car.id)
      .then((s) => setStatus(s.text.replace(`${car.name} — `, "")))
      .catch((err) => setStatus(err instanceof Error ? err.message : String(err)));
  useEffect(() => {
    void load();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [car.id]);

  const run = (action: string) => {
    setConfirming(null);
    carAction(car.id, action)
      .then((text) => setMessage({ text }))
      .catch((err) => setMessage({ text: err instanceof Error ? err.message : String(err), error: true }))
      .finally(() => {
        void load();
        onChanged();
      });
  };

  return (
    <div style={{ display: "flex", flexDirection: "column", gap: 6 }}>
      <div style={{ display: "flex", alignItems: "baseline", gap: 6 }}>
        <span style={{ fontSize: 12, fontWeight: 600 }}>🚗 {car.name}</span>
        <span style={{ flex: 1, fontSize: 11, color: "var(--x-text-2)", overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }} title={status ?? ""}>
          {status ?? "Checking…"}
        </span>
        <button type="button" style={{ ...chip, padding: "2px 6px", background: "transparent", color: "var(--x-text-2)" }} title="Remove this car from XMANDE" onClick={() => setConfirming("__remove")}>
          ✕
        </button>
      </div>
      <div style={{ display: "flex", gap: 6, flexWrap: "wrap" }}>
        {Object.entries(car.actions).map(([a, risk]) => (
          <button key={a} type="button" style={chip} onClick={() => (risk === "ask" ? setConfirming(a) : run(a))}>
            {CAR_ACTION_LABELS[a] ?? a}
          </button>
        ))}
      </div>
      {confirming && (
        <div style={{ display: "flex", alignItems: "center", gap: 8, fontSize: 12, background: "var(--x-l4)", borderRadius: 8, padding: "8px 10px" }}>
          <span style={{ flex: 1 }}>
            {confirming === "__remove" ? `Remove ${car.name} from XMANDE? (It stays in Home Assistant.)` : `${(CAR_ACTION_LABELS[confirming] ?? confirming).replace(/^\S+\s/, "")} ${car.name}?`}
          </span>
          <button
            type="button"
            style={{ ...chip, background: "#8ab4f8", color: "#202124" }}
            onClick={() =>
              confirming === "__remove"
                ? void deleteCar(car.id).then(onChanged).catch((err) => setMessage({ text: String(err), error: true }))
                : run(confirming)
            }
          >
            Yes
          </button>
          <button type="button" style={chip} onClick={() => setConfirming(null)}>
            No
          </button>
        </div>
      )}
      {message && <div style={{ fontSize: 12, color: message.error ? "var(--x-danger)" : "var(--x-success)" }}>{message.text}</div>}
    </div>
  );
}

export default function CarsSection({ cars, onAdd, onChanged }: { cars: Car[] | null; onAdd: () => void; onChanged: () => void }) {
  if (cars === null) return <div style={{ padding: "6px 16px 12px", fontSize: 12, color: "var(--x-text-2)" }}>Checking…</div>;
  if (cars.length === 0) {
    return (
      <div style={{ padding: "4px 16px 12px", display: "flex", alignItems: "center", gap: 10 }}>
        <span style={{ flex: 1, fontSize: 12, color: "var(--x-text-2)" }}>Your own car (Tesla, BMW, Hyundai/Kia…) through Home Assistant: lock, climate, charging, battery.</span>
        <button type="button" style={chip} onClick={onAdd}>
          Add a car
        </button>
      </div>
    );
  }
  return (
    <div style={{ padding: "4px 16px 12px", display: "flex", flexDirection: "column", gap: 10 }}>
      {cars.map((c) => (
        <CarRow key={c.id} car={c} onChanged={onChanged} />
      ))}
    </div>
  );
}
