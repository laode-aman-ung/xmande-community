import { type CSSProperties, type KeyboardEvent, useEffect, useRef, useState } from "react";
import MarkdownText from "../components/MarkdownText";
import { type Note, type NoteColor, NOTE_COLORS, createNote, deleteNote, listNotes, updateNote } from "../lib/notesApi";

/** Google Keep's dark-theme note colors. */
const COLOR_BG: Record<NoteColor, string> = {
  default: "#202124",
  red: "#5c2b29",
  orange: "#614a19",
  yellow: "#635d19",
  green: "#345920",
  teal: "#16504b",
  blue: "#2d555e",
  purple: "#42275e",
  pink: "#5b2245",
  gray: "#3c3f43",
};

const fieldStyle: CSSProperties = {
  width: "100%",
  boxSizing: "border-box",
  background: "transparent",
  border: "none",
  outline: "none",
  color: "var(--x-text)",
  fontFamily: "inherit",
  resize: "none",
  padding: 0,
};

const iconButton: CSSProperties = {
  background: "transparent",
  border: "none",
  color: "var(--x-text)",
  cursor: "pointer",
  borderRadius: 6,
  padding: "3px 6px",
  fontSize: 13,
  lineHeight: 1,
};

function PinIcon({ filled }: { filled: boolean }) {
  return (
    <svg width="14" height="14" viewBox="0 0 24 24" fill={filled ? "currentColor" : "none"} stroke="currentColor" strokeWidth="2" aria-hidden="true">
      <path d="M12 17v5" />
      <path d="M9 3h6l-1 6 4 4v2H6v-2l4-4z" />
    </svg>
  );
}

/** Grows a textarea to fit its text. */
function autoSize(el: HTMLTextAreaElement | null) {
  if (!el) return;
  el.style.height = "auto";
  el.style.height = `${el.scrollHeight}px`;
}

function ColorDots({ value, onPick }: { value: NoteColor; onPick: (c: NoteColor) => void }) {
  return (
    <div style={{ display: "flex", gap: 4, flexWrap: "wrap" }}>
      {NOTE_COLORS.map((c) => (
        <button
          key={c}
          type="button"
          title={c === "default" ? "Default" : c[0].toUpperCase() + c.slice(1)}
          aria-label={`Color ${c}`}
          aria-pressed={value === c}
          onClick={() => onPick(c)}
          style={{
            width: 18,
            height: 18,
            borderRadius: "50%",
            background: COLOR_BG[c],
            border: value === c ? "2px solid #a142f4" : "1px solid var(--x-border-strong)",
            cursor: "pointer",
            padding: 0,
          }}
        />
      ))}
    </div>
  );
}

type Draft = { title: string; text: string; color: NoteColor; pinned: boolean };
const EMPTY_DRAFT: Draft = { title: "", text: "", color: "default", pinned: false };

/** "Take a note…" — collapsed until focused, like Keep. Saved on Close / Ctrl+Enter. */
function Composer({ onSaved }: { onSaved: (note: Note) => void }) {
  const [open, setOpen] = useState(false);
  const [draft, setDraft] = useState<Draft>(EMPTY_DRAFT);
  const [showColors, setShowColors] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const textRef = useRef<HTMLTextAreaElement | null>(null);

  async function close() {
    if (draft.title.trim() || draft.text.trim()) {
      try {
        onSaved(await createNote(draft));
      } catch (err) {
        setError(err instanceof Error ? err.message : String(err));
        return;
      }
    }
    setDraft(EMPTY_DRAFT);
    setShowColors(false);
    setError(null);
    setOpen(false);
  }

  const onKey = (e: KeyboardEvent) => {
    if (e.key === "Enter" && (e.ctrlKey || e.metaKey)) void close();
    if (e.key === "Escape") {
      e.stopPropagation();
      void close();
    }
  };

  if (!open) {
    return (
      <div
        role="button"
        tabIndex={0}
        onClick={() => {
          setOpen(true);
          setTimeout(() => textRef.current?.focus(), 0);
        }}
        onKeyDown={(e) => e.key === "Enter" && setOpen(true)}
        style={{ border: "1px solid var(--x-border-strong)", borderRadius: 8, padding: "10px 12px", color: "var(--x-text-2)", cursor: "text", fontSize: 13 }}
      >
        Take a note…
      </div>
    );
  }
  return (
    <div style={{ border: "1px solid var(--x-border-strong)", borderRadius: 8, padding: "10px 12px", background: COLOR_BG[draft.color] }} onKeyDown={onKey}>
      <div style={{ display: "flex", gap: 6, alignItems: "center" }}>
        <input
          placeholder="Title"
          value={draft.title}
          onChange={(e) => setDraft({ ...draft, title: e.target.value })}
          style={{ ...fieldStyle, fontWeight: 600, fontSize: 14 }}
        />
        <button
          type="button"
          style={{ ...iconButton, color: draft.pinned ? "var(--x-text)" : "var(--x-text-2)" }}
          title={draft.pinned ? "Unpin" : "Pin"}
          aria-label={draft.pinned ? "Unpin" : "Pin"}
          onClick={() => setDraft({ ...draft, pinned: !draft.pinned })}
        >
          <PinIcon filled={draft.pinned} />
        </button>
      </div>
      <textarea
        ref={(el) => {
          textRef.current = el;
          autoSize(el);
        }}
        placeholder="Take a note…"
        value={draft.text}
        rows={2}
        onChange={(e) => {
          setDraft({ ...draft, text: e.target.value });
          autoSize(e.target);
        }}
        style={{ ...fieldStyle, fontSize: 13, marginTop: 6, maxHeight: 260, overflowY: "auto" }}
      />
      {showColors && (
        <div style={{ marginTop: 6 }}>
          <ColorDots value={draft.color} onPick={(color) => setDraft({ ...draft, color })} />
        </div>
      )}
      {error && <div style={{ color: "var(--x-danger)", fontSize: 12, marginTop: 4 }}>{error}</div>}
      <div style={{ display: "flex", justifyContent: "space-between", marginTop: 6 }}>
        <button type="button" style={iconButton} onClick={() => setShowColors((v) => !v)} title="Background color">
          🎨
        </button>
        <button type="button" style={{ ...iconButton, color: "var(--x-text)", fontWeight: 600 }} onClick={() => void close()}>
          Close
        </button>
      </div>
    </div>
  );
}

function NoteCard({
  note,
  onChanged,
  onDeleted,
}: {
  note: Note;
  onChanged: (note: Note) => void;
  onDeleted: (note: Note) => void;
}) {
  const [editing, setEditing] = useState(false);
  const [draft, setDraft] = useState<Draft>(note);
  const [hover, setHover] = useState(false);
  const [showColors, setShowColors] = useState(false);
  const cardRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    if (!editing) setDraft(note);
  }, [note, editing]);

  async function save(changes: Partial<Draft>) {
    try {
      onChanged(await updateNote(note.id, changes));
    } catch {
      setDraft(note); // e.g. emptied note: keep what's stored
    }
  }

  async function finishEditing() {
    setEditing(false);
    setShowColors(false);
    if (draft.title !== note.title || draft.text !== note.text) {
      if (!draft.title.trim() && !draft.text.trim()) {
        onDeleted(note); // Keep drops a note that was emptied
        return;
      }
      await save({ title: draft.title, text: draft.text });
    }
  }

  return (
    <div
      ref={cardRef}
      onMouseEnter={() => setHover(true)}
      onMouseLeave={() => setHover(false)}
      onBlur={(e) => {
        if (editing && !cardRef.current?.contains(e.relatedTarget as Node | null)) void finishEditing();
      }}
      onKeyDown={(e) => {
        if (editing && e.key === "Escape") {
          e.stopPropagation();
          void finishEditing();
        }
      }}
      style={{
        border: `1px solid ${note.color === "default" ? "var(--x-border-strong)" : COLOR_BG[note.color]}`,
        borderRadius: 8,
        padding: "10px 12px 6px",
        background: COLOR_BG[note.color],
        boxShadow: hover || editing ? "0 1px 3px rgba(0,0,0,.6)" : undefined,
      }}
    >
      {editing ? (
        <>
          <input
            value={draft.title}
            placeholder="Title"
            onChange={(e) => setDraft({ ...draft, title: e.target.value })}
            style={{ ...fieldStyle, fontWeight: 600, fontSize: 14 }}
          />
          <textarea
            autoFocus
            value={draft.text}
            placeholder="Note"
            ref={autoSize}
            onChange={(e) => {
              setDraft({ ...draft, text: e.target.value });
              autoSize(e.target);
            }}
            style={{ ...fieldStyle, fontSize: 13, marginTop: 6, maxHeight: 320, overflowY: "auto" }}
          />
        </>
      ) : (
        <div role="button" tabIndex={0} onClick={() => setEditing(true)} onKeyDown={(e) => e.key === "Enter" && setEditing(true)} style={{ cursor: "text" }}>
          {note.title && <div style={{ fontWeight: 600, fontSize: 14, color: "var(--x-text)", marginBottom: 4, wordBreak: "break-word" }}>{note.title}</div>}
          {note.text && (
            <div
              style={{
                fontSize: 13,
                color: "var(--x-text)",
                wordBreak: "break-word",
                maxHeight: 220,
                overflow: "auto",
              }}
            >
              <MarkdownText text={note.text} />
            </div>
          )}
        </div>
      )}
      {showColors && (
        <div style={{ marginTop: 6 }}>
          <ColorDots value={note.color} onPick={(color) => void save({ color })} />
        </div>
      )}
      <div style={{ display: "flex", gap: 2, justifyContent: "flex-end", marginTop: 4, opacity: hover || editing ? 1 : 0, transition: "opacity .12s" }}>
        <button type="button" style={iconButton} title={note.pinned ? "Unpin" : "Pin"} aria-label={note.pinned ? "Unpin" : "Pin"} onClick={() => void save({ pinned: !note.pinned })}>
          <PinIcon filled={note.pinned} />
        </button>
        <button type="button" style={iconButton} title="Background color" aria-label="Background color" onClick={() => setShowColors((v) => !v)}>
          🎨
        </button>
        <button type="button" style={iconButton} title="Delete note" aria-label="Delete note" onClick={() => onDeleted(note)}>
          🗑
        </button>
        {editing && (
          <button type="button" style={{ ...iconButton, color: "var(--x-text)", fontWeight: 600 }} onClick={() => void finishEditing()}>
            Close
          </button>
        )}
      </div>
    </div>
  );
}

/** Keep-style quick notes, popped up from the title bar. */
export default function KeepPopup({ onClose, anchorRight }: { onClose: () => void; anchorRight: number }) {
  const [notes, setNotes] = useState<Note[] | null>(null);
  const [query, setQuery] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [deleted, setDeleted] = useState<Note | null>(null);
  const popupRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    let cancelled = false;
    const timer = setTimeout(
      () =>
        listNotes(query)
          .then((n) => !cancelled && (setNotes(n), setError(null)))
          .catch((err) => !cancelled && setError(err instanceof Error ? err.message : String(err))),
      query ? 200 : 0,
    );
    return () => {
      cancelled = true;
      clearTimeout(timer);
    };
  }, [query]);

  // Close on Escape or a click outside (the title-bar icon toggles it itself).
  useEffect(() => {
    const onDown = (e: MouseEvent) => {
      const target = e.target as HTMLElement | null;
      if (popupRef.current?.contains(target) || target?.closest("[data-keep-toggle]")) return;
      onClose();
    };
    const onKey = (e: globalThis.KeyboardEvent) => e.key === "Escape" && onClose();
    document.addEventListener("mousedown", onDown);
    document.addEventListener("keydown", onKey);
    return () => {
      document.removeEventListener("mousedown", onDown);
      document.removeEventListener("keydown", onKey);
    };
  }, [onClose]);

  useEffect(() => {
    if (!deleted) return;
    const timer = setTimeout(() => setDeleted(null), 6000);
    return () => clearTimeout(timer);
  }, [deleted]);

  const sorted = (list: Note[]) => [...list].sort((a, b) => Number(b.pinned) - Number(a.pinned) || b.updated_at - a.updated_at);
  const upsert = (note: Note) => setNotes((prev) => sorted([note, ...(prev ?? []).filter((n) => n.id !== note.id)]));

  async function remove(note: Note) {
    try {
      await deleteNote(note.id);
      setNotes((prev) => (prev ?? []).filter((n) => n.id !== note.id));
      setDeleted(note);
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    }
  }

  async function undoDelete() {
    if (!deleted) return;
    const { title, text, color, pinned } = deleted;
    setDeleted(null);
    upsert(await createNote({ title, text, color, pinned }));
  }

  const pinned = (notes ?? []).filter((n) => n.pinned);
  const others = (notes ?? []).filter((n) => !n.pinned);
  const section = (label: string) => (
    <div style={{ fontSize: 11, letterSpacing: 0.8, color: "var(--x-text-2)", margin: "10px 2px 6px", textTransform: "uppercase" }}>{label}</div>
  );
  const renderList = (list: Note[]) => (
    <div style={{ display: "flex", flexDirection: "column", gap: 8 }}>
      {list.map((n) => (
        <NoteCard key={n.id} note={n} onChanged={upsert} onDeleted={(note) => void remove(note)} />
      ))}
    </div>
  );

  return (
    <div
      ref={popupRef}
      role="dialog"
      aria-label="Keep notes"
      style={{
        position: "fixed",
        top: 38,
        right: anchorRight,
        width: 380,
        maxHeight: "calc(100vh - 56px)",
        display: "flex",
        flexDirection: "column",
        background: "var(--x-l3)",
        border: "1px solid var(--x-border-strong)",
        borderRadius: 10,
        boxShadow: "var(--x-shadow-pop)",
        zIndex: 1000,
        color: "var(--x-text)",
        WebkitAppRegion: "no-drag",
        userSelect: "text",
      } as CSSProperties}
    >
      <div style={{ padding: "12px 12px 8px", display: "flex", flexDirection: "column", gap: 10, borderBottom: "1px solid var(--x-border-strong)" }}>
        <div style={{ display: "flex", alignItems: "center", gap: 8 }}>
          <span style={{ fontWeight: 600, fontSize: 15 }}>Keep</span>
          <input
            placeholder="Search notes"
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            style={{ flex: 1, minWidth: 0, background: "var(--x-l4)", border: "none", borderRadius: 6, padding: "6px 10px", color: "var(--x-text)", outline: "none", fontSize: 13 }}
          />
        </div>
        {!query && <Composer onSaved={upsert} />}
      </div>
      <div style={{ overflowY: "auto", padding: "0 12px 12px" }}>
        {error && <div style={{ color: "var(--x-danger)", fontSize: 12, marginTop: 10 }}>{error}</div>}
        {notes === null && !error && <div style={{ color: "var(--x-text-2)", fontSize: 13, marginTop: 12 }}>Loading…</div>}
        {notes && notes.length === 0 && (
          <div style={{ color: "var(--x-text-2)", fontSize: 13, textAlign: "center", padding: "24px 0" }}>
            {query ? "No matching notes." : "Notes you add appear here. You can also ask the Assistant: \"catat …\"."}
          </div>
        )}
        {pinned.length > 0 && (
          <>
            {section("Pinned")}
            {renderList(pinned)}
          </>
        )}
        {others.length > 0 && (
          <>
            {pinned.length > 0 ? section("Others") : <div style={{ height: 10 }} />}
            {renderList(others)}
          </>
        )}
      </div>
      {deleted && (
        <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", padding: "8px 12px", borderTop: "1px solid var(--x-border-strong)", fontSize: 13 }}>
          <span>Note deleted</span>
          <button type="button" style={{ ...iconButton, color: "var(--x-info)", fontWeight: 600 }} onClick={() => void undoDelete()}>
            Undo
          </button>
        </div>
      )}
    </div>
  );
}
