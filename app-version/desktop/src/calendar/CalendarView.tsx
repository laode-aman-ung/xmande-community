import { useEffect, useMemo, useState } from "react";
import {
  type CalendarEvent,
  createEvent,
  deleteEvent,
  listAllEvents,
  listEventsForDate,
  toDateStr,
  todayStr,
} from "../lib/calendar";

const WEEKDAYS = ["Mon", "Tue", "Wed", "Thu", "Fri", "Sat", "Sun"];

function startOfMonth(year: number, month: number): Date {
  return new Date(year, month, 1);
}

function daysInMonth(year: number, month: number): number {
  return new Date(year, month + 1, 0).getDate();
}

/** Monday-first weekday index (0 = Monday). */
function mondayIndex(d: Date): number {
  return (d.getDay() + 6) % 7;
}

export default function CalendarView() {
  const now = new Date();
  const [year, setYear] = useState(now.getFullYear());
  const [month, setMonth] = useState(now.getMonth());
  const [selected, setSelected] = useState(todayStr());
  const [events, setEvents] = useState<CalendarEvent[]>(listAllEvents());
  const [title, setTitle] = useState("");
  const [time, setTime] = useState("");
  const [description, setDescription] = useState("");
  const [notifiedKeys, setNotifiedKeys] = useState<Set<string>>(new Set());

  useEffect(() => {
    if ("Notification" in window && Notification.permission === "default") {
      void Notification.requestPermission();
    }
  }, []);

  useEffect(() => {
    const id = setInterval(() => {
      const today = todayStr();
      const hhmm = new Date().toTimeString().slice(0, 5);
      for (const e of listEventsForDate(today)) {
        if (e.time !== hhmm) continue;
        const key = `${e.id}@${hhmm}`;
        if (notifiedKeys.has(key)) continue;
        if ("Notification" in window && Notification.permission === "granted") {
          new Notification(e.title, { body: e.description || "Calendar reminder" });
        }
        setNotifiedKeys((prev) => new Set(prev).add(key));
      }
    }, 15000);
    return () => clearInterval(id);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [notifiedKeys]);

  const eventsByDate = useMemo(() => {
    const map = new Map<string, CalendarEvent[]>();
    for (const e of events) {
      const list = map.get(e.date) ?? [];
      list.push(e);
      map.set(e.date, list);
    }
    return map;
  }, [events]);

  const cells = useMemo(() => {
    const first = startOfMonth(year, month);
    const lead = mondayIndex(first);
    const total = daysInMonth(year, month);
    const out: { date: string; day: number; inMonth: boolean }[] = [];
    for (let i = 0; i < lead; i++) out.push({ date: "", day: 0, inMonth: false });
    for (let d = 1; d <= total; d++) {
      out.push({ date: toDateStr(new Date(year, month, d)), day: d, inMonth: true });
    }
    return out;
  }, [year, month]);

  function changeMonth(delta: number) {
    let m = month + delta;
    let y = year;
    if (m < 0) {
      m = 11;
      y -= 1;
    } else if (m > 11) {
      m = 0;
      y += 1;
    }
    setMonth(m);
    setYear(y);
  }

  function addEvent() {
    if (!title.trim()) return;
    createEvent({ date: selected, time: time || null, title: title.trim(), description: description.trim() });
    setEvents(listAllEvents());
    setTitle("");
    setTime("");
    setDescription("");
  }

  function removeEvent(id: string) {
    deleteEvent(id);
    setEvents(listAllEvents());
  }

  const selectedEvents = eventsByDate.get(selected) ?? [];
  const monthLabel = startOfMonth(year, month).toLocaleDateString(undefined, { month: "long", year: "numeric" });

  return (
    <div style={{ display: "flex", gap: 16, height: "100%" }}>
      <div style={{ flex: 2, display: "flex", flexDirection: "column", minWidth: 0 }}>
        <div style={{ display: "flex", alignItems: "center", gap: 8, marginBottom: 10, flexShrink: 0 }}>
          <button onClick={() => changeMonth(-1)}>‹</button>
          <strong style={{ flex: 1, textAlign: "center" }}>{monthLabel}</strong>
          <button onClick={() => changeMonth(1)}>›</button>
          <button
            onClick={() => {
              setYear(now.getFullYear());
              setMonth(now.getMonth());
              setSelected(todayStr());
            }}
          >
            Today
          </button>
        </div>

        <div style={{ display: "grid", gridTemplateColumns: "repeat(7, 1fr)", gap: 4, flexShrink: 0 }}>
          {WEEKDAYS.map((w) => (
            <div key={w} style={{ textAlign: "center", fontSize: 11, color: "var(--x-muted)", padding: "2px 0" }}>
              {w}
            </div>
          ))}
        </div>
        <div
          style={{
            display: "grid",
            gridTemplateColumns: "repeat(7, 1fr)",
            gridAutoRows: "minmax(44px, 1fr)",
            gap: 4,
            flex: 1,
            overflow: "auto",
          }}
        >
          {cells.map((c, i) => {
            if (!c.inMonth) return <div key={i} />;
            const dayEvents = eventsByDate.get(c.date) ?? [];
            const isSelected = c.date === selected;
            const isToday = c.date === todayStr();
            return (
              <div
                key={i}
                onClick={() => setSelected(c.date)}
                style={{
                  cursor: "pointer",
                  borderRadius: 6,
                  padding: 6,
                  border: isSelected ? "2px solid #2b6cb0" : "1px solid var(--x-border)",
                  background: isToday ? "rgba(233,84,32,0.12)" : "var(--x-l1)",
                  display: "flex",
                  flexDirection: "column",
                  gap: 2,
                }}
              >
                <span style={{ fontSize: 12, color: "var(--x-text)" }}>{c.day}</span>
                {dayEvents.slice(0, 2).map((e) => (
                  <span
                    key={e.id}
                    style={{
                      fontSize: 10,
                      color: "var(--x-success)",
                      overflow: "hidden",
                      textOverflow: "ellipsis",
                      whiteSpace: "nowrap",
                    }}
                  >
                    {e.title}
                  </span>
                ))}
                {dayEvents.length > 2 && (
                  <span style={{ fontSize: 10, color: "var(--x-muted)" }}>+{dayEvents.length - 2} more</span>
                )}
              </div>
            );
          })}
        </div>
      </div>

      <div style={{ flex: 1, display: "flex", flexDirection: "column", minWidth: 220, gap: 10 }}>
        <strong>{selected}</strong>

        <div style={{ flex: 1, overflow: "auto", display: "flex", flexDirection: "column", gap: 8 }}>
          {selectedEvents.length === 0 && <p style={{ color: "var(--x-muted)", fontSize: 13 }}>No events.</p>}
          {selectedEvents.map((e) => (
            <div key={e.id} style={{ background: "var(--x-l1)", borderRadius: 6, padding: 8 }}>
              <div style={{ display: "flex", justifyContent: "space-between", alignItems: "start" }}>
                <div>
                  <div style={{ fontWeight: 600 }}>
                    {e.time && <span style={{ color: "var(--x-text-2)", marginRight: 6 }}>{e.time}</span>}
                    {e.title}
                  </div>
                  {e.description && <div style={{ fontSize: 12, color: "var(--x-text-2)" }}>{e.description}</div>}
                </div>
                <button onClick={() => removeEvent(e.id)} title="Delete">
                  ✕
                </button>
              </div>
            </div>
          ))}
        </div>

        <div style={{ display: "flex", flexDirection: "column", gap: 6, borderTop: "1px solid var(--x-border)", paddingTop: 10 }}>
          <input placeholder="Event title" value={title} onChange={(e) => setTitle(e.target.value)} />
          <input type="time" value={time} onChange={(e) => setTime(e.target.value)} />
          <textarea
            placeholder="Description (optional)"
            value={description}
            onChange={(e) => setDescription(e.target.value)}
            rows={2}
          />
          <button onClick={addEvent}>+ Add event</button>
        </div>
      </div>
    </div>
  );
}
