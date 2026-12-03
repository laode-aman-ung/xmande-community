/**
 * Scheduled tasks in the Tasks app: what the Assistant runs on its own (daily at a time, once,
 * or every N minutes / until it reports), with the last result, Run now, pause and delete.
 * The Assistant can set these up too ("every morning at 7 summarize my email").
 */
import { useEffect, useState } from "react";
import { loadLlmConfig } from "../lib/api";
import { type Schedule, type ScheduleKind, deleteSchedule, listSchedules, runScheduleNow, saveSchedule, setScheduleEnabled } from "../lib/schedulesApi";

const DAYS = ["Mon", "Tue", "Wed", "Thu", "Fri", "Sat", "Sun"];

interface Draft {
  name: string;
  prompt: string;
  kind: ScheduleKind;
  time: string;
  days: number[];
  at: string;
  every: string;
  until: boolean;
  telegram: boolean;
}

const EMPTY: Draft = {
  name: "",
  prompt: "",
  kind: "daily",
  time: "07:00",
  days: [],
  at: "",
  every: "15",
  until: false,
  telegram: false,
};

const EXAMPLES: { label: string; draft: Partial<Draft> }[] = [
  { label: "☀️ Morning briefing", draft: { name: "Morning briefing", prompt: "Ringkas email yang belum dibaca dan tugas hari ini dalam 5 poin singkat.", kind: "daily", time: "07:00" } },
  { label: "⏳ Tell me when a job finishes", draft: { name: "Job selesai", prompt: "Cek status job di workstation. Laporkan hasilnya kalau sudah selesai.", kind: "interval", every: "10", until: true } },
];

const when = (iso: string | null) => (iso ? new Date(iso).toLocaleString("id-ID", { weekday: "short", day: "numeric", month: "short", hour: "2-digit", minute: "2-digit" }) : "—");

export default function ScheduledTasksPanel() {
  const [items, setItems] = useState<Schedule[]>([]);
  const [draft, setDraft] = useState<Draft | null>(null);
  const [message, setMessage] = useState<{ text: string; error?: boolean } | null>(null);
  const [running, setRunning] = useState<string | null>(null);

  const fail = (err: unknown) => setMessage({ text: err instanceof Error ? err.message : String(err), error: true });
  const refresh = () =>
    listSchedules()
      .then((s) => setItems(Array.isArray(s) ? s : []))
      .catch(fail);
  useEffect(() => {
    void refresh();
    const t = setInterval(() => void refresh(), 20000);
    return () => clearInterval(t);
  }, []);

  async function save() {
    if (!draft) return;
    const llm = loadLlmConfig();
    try {
      await saveSchedule({
        name: draft.name,
        prompt: draft.prompt,
        kind: draft.kind,
        time: draft.time,
        days: draft.days,
        at: draft.at,
        every_minutes: Number(draft.every) || 0,
        until_reported: draft.kind === "interval" && draft.until,
        deliver: draft.telegram ? ["notification", "telegram"] : ["notification"],
        provider: llm.provider,
        model: llm.model,
      });
      setDraft(null);
      setMessage({ text: "Scheduled." });
      void refresh();
    } catch (err) {
      fail(err);
    }
  }

  return (
    <div style={{ borderTop: "1px solid var(--x-border-strong)", paddingTop: 10, display: "flex", flexDirection: "column", gap: 8 }}>
      <div style={{ display: "flex", alignItems: "center", gap: 8 }}>
        <strong style={{ flex: 1, fontSize: 13 }}>⏰ Scheduled by the Assistant</strong>
        {!draft && <button onClick={() => setDraft({ ...EMPTY })}>New</button>}
      </div>
      <div style={{ fontSize: 11, color: "var(--x-text-2)" }}>
        Runs on its own and reports as a XMANDE notification (and Telegram if you like). Scheduled runs can only read — never send or change anything.
      </div>

      {draft && (
        <div style={{ display: "flex", flexDirection: "column", gap: 6, background: "var(--x-l1)", border: "1px solid var(--x-border-strong)", borderRadius: 8, padding: 10 }}>
          <div style={{ display: "flex", gap: 6, flexWrap: "wrap" }}>
            {EXAMPLES.map((e) => (
              <button key={e.label} onClick={() => setDraft({ ...draft, ...e.draft })} style={{ fontSize: 12 }}>
                {e.label}
              </button>
            ))}
          </div>
          <input placeholder="Name (e.g. Morning briefing)" value={draft.name} onChange={(e) => setDraft({ ...draft, name: e.target.value })} />
          <textarea
            rows={3}
            placeholder="What should the Assistant do? e.g. Ringkas email yang belum dibaca dan agenda hari ini"
            value={draft.prompt}
            onChange={(e) => setDraft({ ...draft, prompt: e.target.value })}
          />
          <div style={{ display: "flex", gap: 8, alignItems: "center", flexWrap: "wrap", fontSize: 12 }}>
            <select value={draft.kind} onChange={(e) => setDraft({ ...draft, kind: e.target.value as ScheduleKind })}>
              <option value="daily">Every day at</option>
              <option value="once">Once at</option>
              <option value="interval">Every … minutes</option>
            </select>
            {draft.kind === "daily" && (
              <>
                <input type="time" value={draft.time} onChange={(e) => setDraft({ ...draft, time: e.target.value })} />
                {DAYS.map((d, i) => (
                  <label key={d} style={{ display: "flex", gap: 2, alignItems: "center" }}>
                    <input
                      type="checkbox"
                      checked={draft.days.includes(i)}
                      onChange={(e) => setDraft({ ...draft, days: e.target.checked ? [...draft.days, i] : draft.days.filter((x) => x !== i) })}
                    />
                    {d}
                  </label>
                ))}
                <span style={{ color: "var(--x-muted)" }}>(none ticked = every day)</span>
              </>
            )}
            {draft.kind === "once" && <input type="datetime-local" value={draft.at} onChange={(e) => setDraft({ ...draft, at: e.target.value })} />}
            {draft.kind === "interval" && (
              <>
                <input style={{ width: 60 }} value={draft.every} onChange={(e) => setDraft({ ...draft, every: e.target.value.replace(/\D/g, "") })} /> min
                <label style={{ display: "flex", gap: 4, alignItems: "center" }}>
                  <input type="checkbox" checked={draft.until} onChange={(e) => setDraft({ ...draft, until: e.target.checked })} />
                  Report once when it happens, then stop
                </label>
              </>
            )}
          </div>
          <label style={{ display: "flex", gap: 6, alignItems: "center", fontSize: 12 }}>
            <input type="checkbox" checked={draft.telegram} onChange={(e) => setDraft({ ...draft, telegram: e.target.checked })} />
            Also send to my Telegram (Saved Messages)
          </label>
          <div style={{ display: "flex", gap: 8 }}>
            <button onClick={() => void save()} disabled={!draft.prompt.trim()}>
              Save
            </button>
            <button onClick={() => setDraft(null)}>Cancel</button>
          </div>
        </div>
      )}

      {items.length === 0 && !draft && <div style={{ fontSize: 12, color: "var(--x-muted)" }}>Nothing scheduled. Try “every morning at 7, summarize my email” in the Assistant.</div>}

      {items.map((s) => (
        <div key={s.id} style={{ display: "flex", flexDirection: "column", gap: 4, borderTop: "1px solid var(--x-border)", paddingTop: 6, opacity: s.enabled ? 1 : 0.55 }}>
          <div style={{ display: "flex", alignItems: "center", gap: 6, flexWrap: "wrap" }}>
            <span style={{ flex: 1, minWidth: 140, fontSize: 13, fontWeight: 600 }}>
              {s.name} <span style={{ fontSize: 11, fontWeight: 400, color: "var(--x-text-2)" }}>· {s.when}{s.deliver.includes("telegram") ? " · Telegram" : ""}</span>
            </span>
            <span style={{ fontSize: 11, color: "var(--x-text-2)" }}>{s.enabled ? `next: ${when(s.next_run)}` : "paused"}</span>
            <button
              disabled={running === s.id}
              onClick={() => {
                setRunning(s.id);
                runScheduleNow(s.id)
                  .then((r) => setMessage({ text: r.posted ? r.posted.text : "Nothing to report yet." }))
                  .catch(fail)
                  .finally(() => {
                    setRunning(null);
                    void refresh();
                  });
              }}
            >
              {running === s.id ? "Running…" : "Run now"}
            </button>
            <button onClick={() => void setScheduleEnabled(s.id, !s.enabled).then(refresh).catch(fail)}>{s.enabled ? "Pause" : "Resume"}</button>
            <button style={{ color: "var(--x-danger)" }} onClick={() => void deleteSchedule(s.id).then(refresh).catch(fail)}>
              Delete
            </button>
          </div>
          <div style={{ fontSize: 12, color: "var(--x-text)" }}>{s.prompt}</div>
          {s.last_run && (
            <div style={{ fontSize: 12, color: s.last_ok === false ? "var(--x-danger)" : "var(--x-success)", whiteSpace: "pre-wrap", background: "var(--x-l1)", borderRadius: 6, padding: "6px 8px" }}>
              <span style={{ color: "var(--x-muted)" }}>{when(s.last_run)} — </span>
              {s.last_result || "(nothing to report)"}
            </div>
          )}
        </div>
      ))}
      {message && <div style={{ fontSize: 12, color: message.error ? "var(--x-danger)" : "var(--x-success)", whiteSpace: "pre-wrap" }}>{message.text}</div>}
    </div>
  );
}
