import { type MouseEvent, type ReactNode, useEffect, useRef, useState } from "react";
import { type FsDrive, type FsEntry, fsDrives, fsList } from "../lib/api";
import { type ThreadRecord, formatRelativeTime, listThreads } from "../lib/threads";

export function Chevron({ expanded }: { expanded: boolean }) {
  return (
    <svg
      width="8"
      height="8"
      viewBox="0 0 8 8"
      style={{
        flexShrink: 0,
        transform: expanded ? "rotate(90deg)" : "rotate(0deg)",
        transition: "transform 0.12s ease",
      }}
    >
      <path d="M2 1 L6 4 L2 7" stroke="#9a9a9a" strokeWidth="1.4" fill="none" strokeLinecap="round" strokeLinejoin="round" />
    </svg>
  );
}

function FolderIcon({ open }: { open: boolean }) {
  return (
    <svg width="14" height="14" viewBox="0 0 16 16" style={{ flexShrink: 0 }}>
      <path
        d="M1 3.5C1 2.67 1.67 2 2.5 2h3.4c.4 0 .78.16 1.06.44l.8.8c.28.28.66.44 1.06.44H13.5c.83 0 1.5.67 1.5 1.5v7c0 .83-.67 1.5-1.5 1.5h-11A1.5 1.5 0 0 1 1 12.5v-9Z"
        fill={open ? "#F5CF7E" : "#F2C572"}
      />
      <path
        d="M1 6.2h14v6.3c0 .83-.67 1.5-1.5 1.5h-11A1.5 1.5 0 0 1 1 12.5V6.2Z"
        fill={open ? "#E2A53A" : "#E8A83C"}
      />
    </svg>
  );
}

function FileIcon() {
  return (
    <svg width="12" height="14" viewBox="0 0 12 14" style={{ flexShrink: 0 }}>
      <path d="M1.5 1C1.5 .45 1.95 0 2.5 0H7l4 4v8.5c0 .55-.45 1-1 1H2.5c-.55 0-1-.45-1-1V1Z" fill="#D9D9D9" />
      <path d="M7 0v3.5c0 .55.45 1 1 1H12" fill="#B8B8B8" />
    </svg>
  );
}

export function DriveIcon() {
  return (
    <svg width="15" height="14" viewBox="0 0 16 14" style={{ flexShrink: 0 }}>
      <rect x="0.5" y="2" width="15" height="10" rx="1.6" fill="#8A8F98" />
      <rect x="0.5" y="2" width="15" height="4" rx="1.6" fill="#A7ACB4" />
      <circle cx="12.5" cy="9" r="1.1" fill="#6FCF97" />
    </svg>
  );
}

function ThisPCIcon() {
  return (
    <svg width="15" height="15" viewBox="0 0 16 16" style={{ flexShrink: 0 }}>
      <rect x="1" y="2" width="14" height="9" rx="1.2" fill="#3C9CE8" />
      <rect x="2.4" y="3.2" width="11.2" height="6.6" rx="0.4" fill="#BEE0FA" />
      <rect x="6.5" y="11.5" width="3" height="1.4" fill="#2E86D6" />
      <rect x="4.5" y="13" width="7" height="1.2" rx="0.6" fill="#2E86D6" />
    </svg>
  );
}

interface ThreadsInlineProps {
  path: string;
  depth: number;
  threadsVersion: number;
  onSelectThread: (workspacePath: string, thread: ThreadRecord) => void;
  onNewThread: (workspacePath: string) => void;
}

function ThreadsInline({ path, depth, threadsVersion, onSelectThread, onNewThread }: ThreadsInlineProps) {
  const [threads, setThreads] = useState<ThreadRecord[]>(() => listThreads(path));

  useEffect(() => {
    setThreads(listThreads(path));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [path, threadsVersion]);

  const pad = depth * 16 + 4;

  return (
    <div>
      <div
        onClick={() => onNewThread(path)}
        style={{
          paddingLeft: pad,
          cursor: "pointer",
          fontSize: 12,
          color: "var(--x-info)",
          padding: "2px 6px",
          borderRadius: 4,
        }}
      >
        + New thread
      </div>
      {threads.map((t) => (
        <div
          key={t.id}
          onClick={() => onSelectThread(path, t)}
          style={{
            paddingLeft: pad,
            cursor: "pointer",
            display: "flex",
            alignItems: "center",
            gap: 6,
            padding: "2px 6px",
            borderRadius: 4,
            fontSize: 12,
          }}
        >
          <span style={{ overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap", flex: 1, color: "var(--x-text)" }}>
            {t.title}
          </span>
          <span style={{ fontSize: 10, color: "var(--x-muted)", flexShrink: 0 }}>{formatRelativeTime(t.updatedAt)}</span>
        </div>
      ))}
    </div>
  );
}

export interface FileTreeNodeProps {
  entry: FsEntry;
  depth: number;
  icon?: ReactNode;
  trailing?: ReactNode;
  threadsVersion: number;
  fsVersion: number;
  contextMenuEnabled?: boolean;
  onOpenFile: (path: string) => void;
  onSelectThread: (workspacePath: string, thread: ThreadRecord) => void;
  onNewThread: (workspacePath: string) => void;
}

export function FileTreeNode({
  entry,
  depth,
  icon,
  trailing,
  threadsVersion,
  fsVersion,
  contextMenuEnabled = true,
  onOpenFile,
  onSelectThread,
  onNewThread,
}: FileTreeNodeProps) {
  const [expanded, setExpanded] = useState(false);
  const [children, setChildren] = useState<FsEntry[] | null>(null);
  const [loading, setLoading] = useState(false);
  const [hovered, setHovered] = useState(false);
  const isMounted = useRef(false);

  async function toggle() {
    if (!entry.is_dir) {
      onOpenFile(entry.path);
      return;
    }
    if (!expanded && children === null) {
      setLoading(true);
      try {
        const result = await fsList(entry.path);
        setChildren(result.entries);
      } finally {
        setLoading(false);
      }
    }
    setExpanded((e) => !e);
  }

  useEffect(() => {
    if (!isMounted.current) {
      isMounted.current = true;
      return;
    }
    if (!expanded || !entry.is_dir) return;
    setLoading(true);
    fsList(entry.path)
      .then((result) => setChildren(result.entries))
      .finally(() => setLoading(false));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [fsVersion]);

  function handleContextMenu(e: MouseEvent) {
    if (!contextMenuEnabled) return;
    e.preventDefault();
    void window.xone.showFileMenu(entry.path, entry.is_dir, e.clientX, e.clientY);
  }

  return (
    <div>
      <div
        onClick={toggle}
        onContextMenu={handleContextMenu}
        onMouseEnter={() => setHovered(true)}
        onMouseLeave={() => setHovered(false)}
        style={{
          paddingLeft: depth * 16 + 4,
          cursor: "pointer",
          fontSize: 12.5,
          lineHeight: "20px",
          display: "flex",
          alignItems: "center",
          gap: 6,
          padding: "2px 6px",
          borderRadius: 4,
          background: hovered ? "var(--x-hover-bg)" : "transparent",
        }}
      >
        <span style={{ width: 8, display: "inline-flex", alignItems: "center", justifyContent: "center" }}>
          {entry.is_dir && <Chevron expanded={expanded} />}
        </span>
        {icon ?? (entry.is_dir ? <FolderIcon open={expanded} /> : <FileIcon />)}
        <span style={{ overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap", flex: 1, color: "var(--x-text)" }}>
          {entry.name}
        </span>
        {loading && <span style={{ color: "var(--x-muted)" }}>…</span>}
        {trailing}
      </div>
      {expanded && entry.is_dir && (
        <div>
          <ThreadsInline
            path={entry.path}
            depth={depth + 1}
            threadsVersion={threadsVersion}
            onSelectThread={onSelectThread}
            onNewThread={onNewThread}
          />
          {children?.map((c) => (
            <FileTreeNode
              key={c.path}
              entry={c}
              depth={depth + 1}
              threadsVersion={threadsVersion}
              fsVersion={fsVersion}
              contextMenuEnabled={contextMenuEnabled}
              onOpenFile={onOpenFile}
              onSelectThread={onSelectThread}
              onNewThread={onNewThread}
            />
          ))}
        </div>
      )}
    </div>
  );
}

interface Props {
  threadsVersion: number;
  fsVersion: number;
  onOpenFile: (path: string) => void;
  onSelectThread: (workspacePath: string, thread: ThreadRecord) => void;
  onNewThread: (workspacePath: string) => void;
  /** Controlled open state (the sidebar opens "This PC" only while it has focus). */
  expanded?: boolean;
  onToggle?: () => void;
}

export default function FileTree({
  threadsVersion,
  fsVersion,
  onOpenFile,
  onSelectThread,
  onNewThread,
  expanded: expandedProp,
  onToggle,
}: Props) {
  const [expandedState, setExpandedState] = useState(true);
  const expanded = expandedProp ?? expandedState;
  const toggle = onToggle ?? (() => setExpandedState((e) => !e));
  const [drives, setDrives] = useState<FsDrive[] | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    let cancelled = false;

    // agent-core is spawned alongside the window and may take a moment to
    // start listening — retry with backoff instead of failing on the first try.
    async function load(attempt: number): Promise<void> {
      try {
        const result = await fsDrives();
        if (!cancelled) {
          setDrives(result);
          setError(null);
        }
      } catch (err) {
        if (cancelled) return;
        if (attempt < 8) {
          setTimeout(() => load(attempt + 1), 500 * attempt + 500);
        } else {
          setError(err instanceof Error ? err.message : String(err));
        }
      }
    }

    void load(0);
    return () => {
      cancelled = true;
    };
  }, []);

  return (
    <div>
      <div
        onClick={toggle}
        style={{
          cursor: "pointer",
          fontSize: 12.5,
          lineHeight: "20px",
          display: "flex",
          alignItems: "center",
          gap: 6,
          padding: "2px 6px",
          borderRadius: 4,
        }}
      >
        <span style={{ width: 8, display: "inline-flex", alignItems: "center", justifyContent: "center" }}>
          <Chevron expanded={expanded} />
        </span>
        <ThisPCIcon />
        <span style={{ color: "var(--x-text)" }}>This PC</span>
      </div>
      {expanded && (
        <div>
          {error && !drives && <p style={{ color: "var(--x-danger)", fontSize: 12, paddingLeft: 20 }}>{error}</p>}
          {!error && !drives && <p style={{ fontSize: 12, color: "var(--x-muted)", paddingLeft: 20 }}>Loading…</p>}
          {drives?.map((d) => (
            <FileTreeNode
              key={d.path}
              icon={<DriveIcon />}
              depth={1}
              threadsVersion={threadsVersion}
              fsVersion={fsVersion}
              entry={{ name: d.name, path: d.path, is_dir: true, size: 0, modified_at: 0 }}
              onOpenFile={onOpenFile}
              onSelectThread={onSelectThread}
              onNewThread={onNewThread}
            />
          ))}
        </div>
      )}
    </div>
  );
}
