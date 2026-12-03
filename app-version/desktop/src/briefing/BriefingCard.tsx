import { useEffect, useState } from "react";
import { type TaskItem, listEmailAccounts, listEmails, listTasks, telegramDialogs, telegramStatus, weatherText } from "../lib/api";
import { listEventsForDate } from "../lib/calendar";
import { formatDue } from "../lib/taskReminders";
import { getUserItem, setUserItem } from "../lib/userStorage";

export const HOME_CITY_KEY = "xone.homeCity";

function todayStr(): string {
  const d = new Date();
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
}

function shownKey(userId: number): string {
  return `xone.briefingShown.u${userId}`;
}

/** True the first time XMANDE is opened on a given day (per user). */
export function briefingDueToday(userId: number): boolean {
  return localStorage.getItem(shownKey(userId)) !== todayStr();
}

function greeting(): string {
  const h = new Date().getHours();
  return h < 11 ? "Good morning" : h < 15 ? "Good afternoon" : h < 19 ? "Good evening" : "Good night";
}

interface Props {
  userId: number;
  onClose: () => void;
  onOpenApp: (app: "tasks" | "email" | "telegram" | "calendar") => void;
}

/** One-card summary of the day: weather, due tasks, today's events, unread email/Telegram.
 * Each part loads on its own, so one failing (e.g. no email account) doesn't hide the rest. */
export default function BriefingCard({ userId, onClose, onOpenApp }: Props) {
  const [city, setCity] = useState(() => getUserItem(HOME_CITY_KEY) ?? "");
  const [cityDraft, setCityDraft] = useState("");
  const [weather, setWeather] = useState<string | null>(null);
  const [tasks, setTasks] = useState<TaskItem[] | null>(null);
  const [unreadEmail, setUnreadEmail] = useState<number | null>(null);
  const [unreadTelegram, setUnreadTelegram] = useState<number | null>(null);
  const today = todayStr();
  const events = listEventsForDate(today);

  useEffect(() => {
    localStorage.setItem(shownKey(userId), today);
    listTasks()
      .then((all) => setTasks(all.filter((t) => !t.done && t.due && t.due.slice(0, 10) <= today)))
      .catch(() => setTasks(null));
    listEmailAccounts()
      .then(({ accounts }) =>
        accounts.length === 0
          ? undefined
          : Promise.all(accounts.map((a) => listEmails(a.id, { unreadOnly: true }).catch(() => []))).then((lists) =>
              setUnreadEmail(lists.reduce((sum, m) => sum + m.length, 0)),
            ),
      )
      .catch(() => setUnreadEmail(null));
    telegramStatus()
      .then((s) =>
        s.logged_in
          ? telegramDialogs().then((d) => setUnreadTelegram(d.reduce((sum, x) => sum + x.unread_count, 0)))
          : undefined,
      )
      .catch(() => setUnreadTelegram(null));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [userId]);

  useEffect(() => {
    if (!city) return;
    setWeather(null);
    weatherText(city)
      .then((text) => {
        const lines = text.split("\n");
        setWeather([lines.find((l) => l.startsWith("Now:")), lines.find((l) => l.startsWith(today))].filter(Boolean).join("\n") || text);
      })
      .catch(() => setWeather("Weather unavailable right now."));
  }, [city, today]);

  const dateLabel = new Date().toLocaleDateString(undefined, { weekday: "long", day: "numeric", month: "long" });

  return (
    <div
      className="xone-app"
      style={{
        position: "relative",
        margin: "0 0 12px",
        padding: "14px 16px",
        borderRadius: 12,
        border: "1px solid var(--x-border)",
        background: "linear-gradient(135deg, rgba(233,84,32,0.12), rgba(30,30,30,0.6))",
        fontSize: 13,
        display: "flex",
        flexDirection: "column",
        gap: 8,
        flexShrink: 0,
      }}
    >
      <button onClick={onClose} title="Close" style={{ position: "absolute", top: 8, right: 8, padding: "2px 8px", fontSize: 12 }}>
        {"✕"}
      </button>
      <div style={{ fontSize: 15, fontWeight: 600 }}>
        {"☀️"} {greeting()} — {dateLabel}
      </div>

      <div>
        {city ? (
          <span style={{ whiteSpace: "pre-wrap", color: "var(--x-text)" }}>
            <b>{city}:</b> {weather ?? "Loading weather…"}
          </span>
        ) : (
          <span style={{ display: "flex", gap: 6, alignItems: "center", flexWrap: "wrap" }}>
            <span style={{ color: "var(--x-text-2)" }}>Set your city for the weather:</span>
            <input style={{ width: 160 }} placeholder="e.g. Gorontalo" value={cityDraft} onChange={(e) => setCityDraft(e.target.value)} />
            <button
              disabled={!cityDraft.trim()}
              onClick={() => {
                setUserItem(HOME_CITY_KEY, cityDraft.trim());
                setCity(cityDraft.trim());
              }}
            >
              Save
            </button>
          </span>
        )}
      </div>

      <div>
        <b>Tasks:</b>{" "}
        {tasks === null ? (
          <span style={{ color: "var(--x-muted)" }}>unavailable</span>
        ) : tasks.length === 0 ? (
          <span style={{ color: "var(--x-text-2)" }}>nothing due today.</span>
        ) : (
          <button onClick={() => onOpenApp("tasks")} style={{ padding: "1px 8px", fontSize: 12 }}>
            {tasks.length} due or overdue
          </button>
        )}
        {tasks && tasks.length > 0 && (
          <ul style={{ margin: "4px 0 0", paddingLeft: 18, color: "var(--x-text)" }}>
            {tasks.slice(0, 4).map((t) => (
              <li key={t.id}>
                {t.title} <span style={{ color: "var(--x-text-2)" }}>({formatDue(t.due as string)})</span>
              </li>
            ))}
          </ul>
        )}
      </div>

      <div>
        <b>Calendar:</b>{" "}
        {events.length === 0 ? (
          <span style={{ color: "var(--x-text-2)" }}>no events today.</span>
        ) : (
          <span style={{ color: "var(--x-text)" }}>{events.map((e) => (e.time ? `${e.time} ${e.title}` : e.title)).join(" · ")}</span>
        )}
      </div>

      {(unreadEmail !== null || unreadTelegram !== null) && (
        <div style={{ display: "flex", gap: 8, flexWrap: "wrap" }}>
          {unreadEmail !== null && (
            <button onClick={() => onOpenApp("email")} style={{ padding: "1px 8px", fontSize: 12 }}>
              {"✉️"} {unreadEmail} unread email{unreadEmail === 1 ? "" : "s"}
            </button>
          )}
          {unreadTelegram !== null && (
            <button onClick={() => onOpenApp("telegram")} style={{ padding: "1px 8px", fontSize: 12 }}>
              Telegram: {unreadTelegram} unread
            </button>
          )}
        </div>
      )}
    </div>
  );
}
