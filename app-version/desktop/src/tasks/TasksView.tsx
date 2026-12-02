import { useEffect, useState } from "react";
import { type TaskItem, createTask, deleteTask, listTasks, updateTask } from "../lib/api";
import { formatDue, taskDueTime } from "../lib/taskReminders";
import ScheduledTasksPanel from "./ScheduledTasksPanel";

type Filter = "open" | "today" | "done" | "all";

const FILTERS: { key: Filter; label: string }[] = [
  { key: "open", label: "Open" },
  { key: "today", label: "Today" },
  { key: "done", label: "Done" },
  { key: "all", label: "All" },
];

// The Assistant can add or complete tasks at any time, so the list refreshes itself.
const REFRESH_MS = 10000;

function todayStr(): string {
  const d = new Date();
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
}

export default function TasksView({ userId }: { userId: number }) {
  const [tasks, setTasks] = useState<TaskItem[]>([]);
  const [filter, setFilter] = useState<Filter>("open");
  const [title, setTitle] = useState("");
  const [date, setDate] = useState("");
  const [time, setTime] = useState("");
  const [notes, setNotes] = useState("");
  const [error, setError] = useState<string | null>(null);

  async function refresh() {
    try {
      setTasks(await listTasks());
      setError(null);
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    }
  }

  useEffect(() => {
    void refresh();
    const id = setInterval(() => void refresh(), REFRESH_MS);
    return () => clearInterval(id);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [userId]);

  async function add() {
    if (!title.trim()) return;
    const due = date ? (time ? `${date}T${time}` : date) : null;
    try {
      await createTask(title.trim(), due, notes.trim());
      setTitle("");
      setDate("");
      setTime("");
      setNotes("");
      await refresh();
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    }
  }

  async function toggle(task: TaskItem) {
    await updateTask(task.id, { done: !task.done });
    await refresh();
  }

  async function remove(task: TaskItem) {
    await deleteTask(task.id);
    await refresh();
  }

  const today = todayStr();
  const now = Date.now();
  const visible = tasks.filter((t) => {
    if (filter === "open") return !t.done;
    if (filter === "done") return t.done;
    if (filter === "today") return !t.done && !!t.due && t.due.slice(0, 10) <= today;
    return true;
  });

  return (
    <div style={{ maxWidth: 720, display: "flex", flexDirection: "column", gap: 14 }}>
      <div style={{ display: "flex", flexDirection: "column", gap: 8 }}>
        <div style={{ display: "flex", gap: 8 }}>
          <input
            style={{ flex: 1, minWidth: 0 }}
            placeholder="New task, e.g. Pay the electricity bill"
            value={title}
            onChange={(e) => setTitle(e.target.value)}
            onKeyDown={(e) => e.key === "Enter" && add()}
          />
          <input type="date" value={date} onChange={(e) => setDate(e.target.value)} title="Due date (optional)" />
          <input type="time" value={time} onChange={(e) => setTime(e.target.value)} disabled={!date} title="Due time (optional)" />
          <button onClick={add} disabled={!title.trim()}>
            Add
          </button>
        </div>
        <input placeholder="Notes (optional)" value={notes} onChange={(e) => setNotes(e.target.value)} />
        <span style={{ fontSize: 11, color: "var(--x-muted)" }}>
          You'll get a reminder when a task is due (date-only tasks at 08:00). The Assistant can add tasks too — try
          "ingatkan saya bayar listrik tanggal 5".
        </span>
      </div>

      <div style={{ display: "flex", gap: 6 }}>
        {FILTERS.map((f) => (
          <button
            key={f.key}
            onClick={() => setFilter(f.key)}
            style={filter === f.key ? { borderColor: "#e95420", background: "rgba(233,84,32,0.18)" } : undefined}
          >
            {f.label}
          </button>
        ))}
      </div>

      {error && <p style={{ color: "var(--x-danger)", fontSize: 12, margin: 0 }}>{error}</p>}
      {visible.length === 0 && <p style={{ color: "var(--x-muted)", margin: 0 }}>No tasks here.</p>}

      <div style={{ display: "flex", flexDirection: "column", gap: 6 }}>
        {visible.map((t) => {
          const due = taskDueTime(t);
          const overdue = !t.done && due !== null && due < now;
          return (
            <div
              key={t.id}
              style={{
                display: "flex",
                alignItems: "flex-start",
                gap: 10,
                padding: "8px 10px",
                borderRadius: 8,
                border: "1px solid var(--x-border)",
                background: "var(--x-l1)",
              }}
            >
              <input type="checkbox" checked={t.done} onChange={() => void toggle(t)} style={{ marginTop: 3 }} />
              <div style={{ flex: 1, minWidth: 0 }}>
                <div style={{ textDecoration: t.done ? "line-through" : "none", color: t.done ? "var(--x-muted)" : "var(--x-text)" }}>
                  {t.title}
                </div>
                {(t.due || t.notes) && (
                  <div style={{ fontSize: 12, color: "var(--x-text-2)", marginTop: 2, display: "flex", gap: 10, flexWrap: "wrap" }}>
                    {t.due && <span style={{ color: overdue ? "var(--x-danger)" : "var(--x-text-2)" }}>{overdue ? "Overdue · " : ""}{formatDue(t.due)}</span>}
                    {t.notes && <span style={{ overflowWrap: "anywhere" }}>{t.notes}</span>}
                  </div>
                )}
              </div>
              <button onClick={() => void remove(t)} title="Delete task" style={{ padding: "2px 8px", fontSize: 12 }}>
                {"✕"}
              </button>
            </div>
          );
        })}
      </div>
      <ScheduledTasksPanel />
    </div>
  );
}
