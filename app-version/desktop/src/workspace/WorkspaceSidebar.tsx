import { type CSSProperties, type MouseEvent, useEffect, useMemo, useRef, useState } from "react";
import FileTree, { Chevron, FileTreeNode } from "../explorer/FileTree";
import { fsDelete } from "../lib/api";
import {
  type ThreadRecord,
  createThread,
  duplicateThread,
  formatRelativeTime,
  listAllThreads,
  renameThread,
} from "../lib/threads";
import {
  NO_WORKSPACE_LABEL,
  defaultWorkspacePathFromHome,
  isDefaultWorkspacePath,
  savedWorkspacesStorageKey,
} from "../lib/workspace";
import {
  DesktopIcon,
  DocumentsIcon,
  DownloadsIcon,
  MusicIcon,
  PicturesIcon,
  VideosIcon,
  XoneIcon,
  QuickAccessIcon,
} from "./QuickAccessIcons";
import ActuatorsMenu from "./ActuatorsMenu";
import ConnectorsMenu, { type ConnectorApp } from "./ConnectorsMenu";
import UserMenu from "./UserMenu";

const QUICK_ACCESS: { label: string; folder: string; Icon: () => JSX.Element }[] = [
  { label: "XMANDE", folder: "XMANDE", Icon: XoneIcon },
  { label: "Desktop", folder: "Desktop", Icon: DesktopIcon },
  { label: "Downloads", folder: "Downloads", Icon: DownloadsIcon },
  { label: "Documents", folder: "Documents", Icon: DocumentsIcon },
  { label: "Pictures", folder: "Pictures", Icon: PicturesIcon },
  { label: "Music", folder: "Music", Icon: MusicIcon },
  { label: "Videos", folder: "Videos", Icon: VideosIcon },
];

function joinPath(base: string, name: string): string {
  const sep = base.includes("\\") ? "\\" : "/";
  return base.endsWith(sep) ? `${base}${name}` : `${base}${sep}${name}`;
}

export interface Workspace {
  name: string;
  path: string;
  lastOpenedAt: number;
}

interface Props {
  userId: number;
  defaultWorkspacePath: string | null;
  activeThreadId: string | null;
  onSelectWorkspace: (workspace: Workspace | null) => void;
  onSelectThread: (thread: ThreadRecord) => void;
  onNewThread: (thread: ThreadRecord) => void;
  onRenameThread: (thread: ThreadRecord) => void;
  onDeleteThread: (id: string) => void;
  onOpenFile: (path: string) => void;
  threadsVersion: number;
  username: string;
  phoneNumber?: string;
  onOpenSettings: () => void;
  /** Opens the app where a connector is managed (Connectors popup). */
  onOpenApp: (app: ConnectorApp) => void;
  onSwitchUser: () => void;
  onLogout: () => void;
  width?: number;
}

const RECENTS_LIMIT = 20;

// Threads fill the sidebar and scroll on their own. Quick Access and This PC sit just above
// Connectors as one-line menus; the one the user clicks opens to a third of the sidebar's
// height (scrolling on its own) while it has focus, and folds back to its line as soon as
// the user clicks anywhere else.
const sidebarSectionStyle: CSSProperties = {
  flex: "1 1 0",
  minHeight: 0,
  overflowY: "auto",
  padding: "8px 6px",
  borderBottom: "1px solid var(--x-border)",
};

type FoldoutMenu = "quick-access" | "this-pc";

function foldoutStyle(open: boolean, divider: boolean): CSSProperties {
  return {
    flex: open ? "0 0 33.333%" : "0 0 auto",
    minHeight: 0,
    overflowY: open ? "auto" : "hidden",
    padding: "4px 6px",
    borderBottom: divider ? "1px solid var(--x-border)" : undefined,
  };
}

const foldoutHeaderStyle: CSSProperties = {
  cursor: "pointer",
  fontSize: 12.5,
  lineHeight: "20px",
  display: "flex",
  alignItems: "center",
  gap: 6,
  padding: "2px 6px",
  borderRadius: 4,
  width: "100%",
  background: "transparent",
  border: "none",
  color: "var(--x-text)",
  textAlign: "left",
};

const sidebarRowButtonStyle: CSSProperties = {
  display: "flex",
  alignItems: "center",
  gap: 8,
  width: "100%",
  textAlign: "left",
  background: "transparent",
  border: "none",
  color: "var(--x-text)",
  padding: "6px 4px",
  borderRadius: 6,
  cursor: "pointer",
  fontSize: 13,
};

function loadWorkspaces(userId: number): Workspace[] {
  const raw = localStorage.getItem(savedWorkspacesStorageKey(userId));
  if (!raw) return [];
  try {
    return JSON.parse(raw) as Workspace[];
  } catch {
    return [];
  }
}

function baseName(path: string): string {
  return path.split(/[\\/]/).filter(Boolean).pop() ?? path;
}

export default function WorkspaceSidebar({
  userId,
  defaultWorkspacePath,
  activeThreadId,
  onSelectWorkspace,
  onSelectThread,
  onNewThread,
  onRenameThread,
  onDeleteThread,
  onOpenFile,
  threadsVersion,
  username,
  phoneNumber,
  onOpenSettings,
  onOpenApp,
  onSwitchUser,
  onLogout,
  width = 260,
}: Props) {
  const [workspaces, setWorkspaces] = useState<Workspace[]>(() => loadWorkspaces(userId));
  const [threadsOpen, setThreadsOpen] = useState(true);
  // Which fold-out menu is open; null = both folded (the default).
  const [openMenu, setOpenMenu] = useState<FoldoutMenu | null>(null);
  const quickAccessRef = useRef<HTMLElement | null>(null);
  const thisPcRef = useRef<HTMLElement | null>(null);
  const toggleMenu = (menu: FoldoutMenu) => setOpenMenu((cur) => (cur === menu ? null : menu));

  // Losing focus folds the open menu back: a press anywhere outside it (other sidebar
  // parts, the chat, an app). Not on window blur: the file tree's right-click menu is a
  // native menu, and it would fold the tree away from under it.
  // A press on the *other* menu is left to that menu's own click, which switches straight
  // from one to the other: folding on mousedown would shift the sidebar under the cursor,
  // so the mouseup lands elsewhere and the click never opens the other menu.
  useEffect(() => {
    if (!openMenu) return;
    const onDown = (e: globalThis.MouseEvent) => {
      const target = e.target as Node;
      if (quickAccessRef.current?.contains(target) || thisPcRef.current?.contains(target)) return;
      setOpenMenu(null);
    };
    document.addEventListener("mousedown", onDown);
    return () => document.removeEventListener("mousedown", onDown);
  }, [openMenu]);
  const [threadsLimit, setThreadsLimit] = useState(RECENTS_LIMIT);
  const [contextMenu, setContextMenu] = useState<{ thread: ThreadRecord; x: number; y: number } | null>(null);
  const [renamingThreadId, setRenamingThreadId] = useState<string | null>(null);
  const [renameDraft, setRenameDraft] = useState("");
  const [searchOpen, setSearchOpen] = useState(false);
  const [query, setQuery] = useState("");
  const [homeDir, setHomeDir] = useState<string | null>(null);
  const [fsVersion, setFsVersion] = useState(0);

  useEffect(() => {
    if (!contextMenu) return;
    const close = () => setContextMenu(null);
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") setContextMenu(null);
    };
    window.addEventListener("click", close);
    window.addEventListener("keydown", onKey);
    return () => {
      window.removeEventListener("click", close);
      window.removeEventListener("keydown", onKey);
    };
  }, [contextMenu]);

  useEffect(() => {
    window.xone.getHomeDir().then(setHomeDir);
  }, []);

  useEffect(() => {
    return window.xone.onFileContextAction(({ action, path }) => {
      if (action === "new-thread") {
        handleNewThread(path);
      } else if (action === "delete") {
        fsDelete(path)
          .then(() => setFsVersion((v) => v + 1))
          .catch((err) => console.error("Failed to delete", path, err));
      }
    });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  useEffect(() => {
    localStorage.setItem(savedWorkspacesStorageKey(userId), JSON.stringify(workspaces));
  }, [userId, workspaces]);

  function touchWorkspace(path: string): Workspace {
    const existing = workspaces.find((w) => w.path === path);
    const fresh = existing ? { ...existing, lastOpenedAt: Date.now() } : { name: baseName(path), path, lastOpenedAt: Date.now() };
    setWorkspaces((prev) => [fresh, ...prev.filter((w) => w.path !== path)]);
    onSelectWorkspace(fresh);
    return fresh;
  }

  async function handleNewDefaultThread() {
    const targetPath = defaultWorkspacePath ?? defaultWorkspacePathFromHome(await window.xone.getHomeDir());
    handleNewThread(targetPath);
  }

  function removeWorkspace(path: string, e: MouseEvent) {
    e.stopPropagation();
    setWorkspaces((prev) => prev.filter((w) => w.path !== path));
  }

  function handleSelectThread(workspacePath: string, thread: ThreadRecord) {
    if (isDefaultWorkspacePath(workspacePath, defaultWorkspacePath)) {
      onSelectWorkspace(null);
    } else {
      touchWorkspace(workspacePath);
    }
    onSelectThread(thread);
  }

  function handleNewThread(workspacePath: string) {
    if (isDefaultWorkspacePath(workspacePath, defaultWorkspacePath)) {
      onSelectWorkspace(null);
    } else {
      touchWorkspace(workspacePath);
    }
    onNewThread(createThread(workspacePath));
  }

  const sortedWorkspaces = [...workspaces].sort((a, b) => b.lastOpenedAt - a.lastOpenedAt);
  const recentThreads = useMemo(() => listAllThreads(), [threadsVersion]);
  const trimmedQuery = query.trim().toLowerCase();
  const filteredWorkspaces = trimmedQuery
    ? sortedWorkspaces.filter(
        (w) => w.name.toLowerCase().includes(trimmedQuery) || w.path.toLowerCase().includes(trimmedQuery),
      )
    : sortedWorkspaces;

  const matchedThreads = useMemo(() => {
    if (!trimmedQuery) return [] as { thread: ThreadRecord; snippet?: string }[];
    const out: { thread: ThreadRecord; snippet?: string }[] = [];
    for (const t of recentThreads) {
      if (
        t.title.toLowerCase().includes(trimmedQuery) ||
        baseName(t.workspacePath).toLowerCase().includes(trimmedQuery)
      ) {
        out.push({ thread: t });
        continue;
      }
      const hitMsg = t.history.find((m) => typeof m.content === "string" && m.content.toLowerCase().includes(trimmedQuery));
      if (hitMsg && typeof hitMsg.content === "string") {
        const idx = hitMsg.content.toLowerCase().indexOf(trimmedQuery);
        const start = Math.max(0, idx - 22);
        const end = Math.min(hitMsg.content.length, idx + trimmedQuery.length + 38);
        const raw = hitMsg.content.slice(start, end).replace(/\s+/g, " ").trim();
        out.push({ thread: t, snippet: `${start > 0 ? "…" : ""}${raw}${end < hitMsg.content.length ? "…" : ""}` });
      }
    }
    return out.slice(0, 30);
  }, [recentThreads, trimmedQuery]);

  function renderWorkspaceRow(w: Workspace) {
    return (
      <FileTreeNode
        key={w.path}
        depth={0}
        threadsVersion={threadsVersion}
        fsVersion={fsVersion}
        contextMenuEnabled={false}
        entry={{ name: w.name, path: w.path, is_dir: true, size: 0, modified_at: 0 }}
        onOpenFile={onOpenFile}
        onSelectThread={handleSelectThread}
        onNewThread={handleNewThread}
        trailing={
          <span style={{ fontSize: 10, color: "var(--x-muted)", flexShrink: 0, display: "flex", gap: 4 }}>
            {formatRelativeTime(w.lastOpenedAt)}
            <button
              onClick={(e) => removeWorkspace(w.path, e)}
              title="Remove workspace folder"
              style={{ fontSize: 10, opacity: 0.6 }}
            >
              &times;
            </button>
          </span>
        }
      />
    );
  }

  return (
    <aside
      style={{
        width,
        flexShrink: 0,
        borderRight: "1px solid var(--x-border)",
        display: "flex",
        flexDirection: "column",
        overflow: "hidden",
        background: "var(--x-l1)",
      }}
    >
      <section style={sidebarSectionStyle}>
        <button onClick={() => void handleNewDefaultThread()} style={sidebarRowButtonStyle} title="New Thread di folder XMANDE (No Workspace)">
          <span style={{ fontSize: 14 }}>+</span> New Thread
        </button>
        <button
          onClick={() => {
            setSearchOpen((v) => {
              if (v) setQuery("");
              return !v;
            });
          }}
          style={sidebarRowButtonStyle}
        >
          <span>{"\u{1F50D}"}</span> Search
        </button>
        {searchOpen && (
          <input
            autoFocus
            placeholder="Search folders or threads..."
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === "Escape") {
                setQuery("");
                setSearchOpen(false);
              }
            }}
            style={{ width: "100%", margin: "2px 0 6px", fontSize: 12, boxSizing: "border-box" }}
          />
        )}
        {searchOpen && trimmedQuery && (
          <div style={{ display: "flex", flexDirection: "column", gap: 4, marginBottom: 6 }}>
            {filteredWorkspaces.length === 0 && matchedThreads.length === 0 && (
              <p style={{ fontSize: 12, color: "var(--x-muted)", margin: "2px 6px" }}>No matches.</p>
            )}
            {filteredWorkspaces.length > 0 && (
              <>
                <div style={{ fontSize: 10, color: "var(--x-muted)", textTransform: "uppercase", padding: "2px 6px" }}>
                  Folders
                </div>
                {filteredWorkspaces.map(renderWorkspaceRow)}
              </>
            )}
            {matchedThreads.length > 0 && (
              <>
                <div style={{ fontSize: 10, color: "var(--x-muted)", textTransform: "uppercase", padding: "2px 6px" }}>
                  Threads
                </div>
                {matchedThreads.map(({ thread: t, snippet }) => (
                  <button
                    key={t.id}
                    type="button"
                    onClick={() => handleSelectThread(t.workspacePath, t)}
                    style={{
                      ...sidebarRowButtonStyle,
                      alignItems: "flex-start",
                      flexDirection: "column",
                      gap: 1,
                      padding: "4px 8px",
                    }}
                    title={t.title}
                  >
                    <span style={{ display: "flex", alignItems: "center", gap: 6, width: "100%" }}>
                      <span style={{ fontSize: 11, flexShrink: 0 }}>{"\u{1F4AC}"}</span>
                      <span
                        style={{
                          flex: 1,
                          overflow: "hidden",
                          textOverflow: "ellipsis",
                          whiteSpace: "nowrap",
                          fontSize: 12,
                          fontWeight: 500,
                        }}
                      >
                        {t.title}
                      </span>
                      <span style={{ fontSize: 10, color: "var(--x-muted)", flexShrink: 0 }}>
                        {formatRelativeTime(t.updatedAt)}
                      </span>
                    </span>
                    {snippet && (
                      <span
                        style={{
                          fontSize: 11,
                          color: "var(--x-text-2)",
                          paddingLeft: 18,
                          overflow: "hidden",
                          textOverflow: "ellipsis",
                          whiteSpace: "nowrap",
                          width: "100%",
                          boxSizing: "border-box",
                        }}
                      >
                        {snippet}
                      </span>
                    )}
                  </button>
                ))}
              </>
            )}
          </div>
        )}

        <button onClick={() => setThreadsOpen((v) => !v)} style={sidebarRowButtonStyle}>
          <span style={{ fontSize: 10, width: 10, display: "inline-block" }}>
            {threadsOpen ? "▾" : "▸"}
          </span>
          Threads
        </button>
        {threadsOpen && (
          <div style={{ display: "flex", flexDirection: "column", gap: 2, paddingLeft: 6 }}>
            {recentThreads.length === 0 && (
              <p style={{ fontSize: 12, color: "var(--x-muted)", margin: "4px 0" }}>
                No threads yet. Start a conversation in the Assistant to create one.
              </p>
            )}
            {recentThreads.slice(0, threadsLimit).map((t) => {
              const msgCount = t.history.filter((m) => m.role === "user" || m.role === "assistant").length;
              const isActive = t.id === activeThreadId;
              const isRenaming = t.id === renamingThreadId;
              const wsLabel = isDefaultWorkspacePath(t.workspacePath, defaultWorkspacePath)
                ? NO_WORKSPACE_LABEL
                : baseName(t.workspacePath);

              const commitRename = () => {
                const updated = renameThread(t.id, renameDraft);
                if (updated) onRenameThread(updated);
                setRenamingThreadId(null);
              };

              return (
                <div
                  key={t.id}
                  onContextMenu={(e) => {
                    e.preventDefault();
                    e.stopPropagation();
                    setContextMenu({ thread: t, x: e.clientX, y: e.clientY });
                  }}
                  style={{
                    display: "flex",
                    alignItems: "center",
                    borderRadius: 6,
                    background: isActive ? "var(--x-selected-bg)" : "transparent",
                  }}
                >
                  {isRenaming ? (
                    <input
                      autoFocus
                      value={renameDraft}
                      onChange={(e) => setRenameDraft(e.target.value)}
                      onBlur={commitRename}
                      onKeyDown={(e) => {
                        if (e.key === "Enter") commitRename();
                        if (e.key === "Escape") setRenamingThreadId(null);
                      }}
                      style={{
                        flex: 1,
                        margin: "4px 6px",
                        fontSize: 12,
                        background: "var(--x-l0)",
                        color: "var(--x-text)",
                        border: "1px solid #4a90e2",
                        borderRadius: 4,
                        padding: "2px 6px",
                      }}
                    />
                  ) : (
                    <>
                    <button
                      onClick={() => handleSelectThread(t.workspacePath, t)}
                      title={`${t.title}\n${t.workspacePath}`}
                      style={{
                        ...sidebarRowButtonStyle,
                        flex: 1,
                        minWidth: 0,
                        flexDirection: "column",
                        alignItems: "stretch",
                        gap: 2,
                        padding: "5px 6px",
                      }}
                    >
                      <div style={{ display: "flex", alignItems: "center", gap: 6, minWidth: 0 }}>
                        <span style={{ fontSize: 11, flexShrink: 0 }}>{"💬"}</span>
                        <span
                          style={{
                            flex: 1,
                            overflow: "hidden",
                            textOverflow: "ellipsis",
                            whiteSpace: "nowrap",
                            fontSize: 12,
                            color: isActive ? "var(--x-selected-text)" : "var(--x-text)",
                            fontWeight: isActive ? 600 : 400,
                          }}
                        >
                          {t.title}
                        </span>
                        <span style={{ fontSize: 10, color: "var(--x-muted)", flexShrink: 0 }}>
                          {formatRelativeTime(t.updatedAt)}
                        </span>
                      </div>
                      <div
                        style={{
                          display: "flex",
                          alignItems: "center",
                          justifyContent: "space-between",
                          gap: 6,
                          paddingLeft: 17,
                          fontSize: 10,
                          color: "var(--x-muted)",
                        }}
                      >
                        <span style={{ overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>
                          {wsLabel}
                        </span>
                        <span style={{ flexShrink: 0 }}>{msgCount} msg</span>
                      </div>
                    </button>
                    <button
                      type="button"
                      aria-label="Thread actions"
                      title="Thread actions"
                      onClick={(e) => {
                        e.stopPropagation();
                        const rect = e.currentTarget.getBoundingClientRect();
                        setContextMenu({ thread: t, x: rect.left, y: rect.bottom + 2 });
                      }}
                      style={{
                        background: "transparent",
                        border: "none",
                        color: "var(--x-muted)",
                        cursor: "pointer",
                        padding: "4px 6px",
                        marginRight: 2,
                        borderRadius: 4,
                        fontSize: 14,
                        lineHeight: 1,
                        flexShrink: 0,
                      }}
                    >
                      {"⋮"}
                    </button>
                    </>
                  )}
                </div>
              );
            })}
            {contextMenu && (
              <div
                onClick={(e) => e.stopPropagation()}
                style={{
                  position: "fixed",
                  left: contextMenu.x,
                  top: contextMenu.y,
                  zIndex: 1000,
                  minWidth: 150,
                  background: "var(--x-l2)",
                  border: "1px solid var(--x-border-strong)",
                  borderRadius: 6,
                  padding: 4,
                  boxShadow: "0 6px 18px rgba(0,0,0,0.45)",
                  display: "flex",
                  flexDirection: "column",
                  gap: 2,
                }}
              >
                <button
                  onClick={() => {
                    const target = contextMenu.thread;
                    setContextMenu(null);
                    handleSelectThread(target.workspacePath, target);
                  }}
                  style={{ ...sidebarRowButtonStyle, padding: "5px 8px", fontSize: 12 }}
                >
                  Open
                </button>
                <button
                  onClick={() => {
                    const target = contextMenu.thread;
                    setContextMenu(null);
                    setRenameDraft(target.title);
                    setRenamingThreadId(target.id);
                  }}
                  style={{ ...sidebarRowButtonStyle, padding: "5px 8px", fontSize: 12 }}
                >
                  Rename
                </button>
                <button
                  onClick={() => {
                    const target = contextMenu.thread;
                    setContextMenu(null);
                    const copy = duplicateThread(target.id);
                    if (copy) {
                      if (isDefaultWorkspacePath(copy.workspacePath, defaultWorkspacePath)) {
                        onSelectWorkspace(null);
                      } else {
                        touchWorkspace(copy.workspacePath);
                      }
                      onNewThread(copy);
                    }
                  }}
                  style={{ ...sidebarRowButtonStyle, padding: "5px 8px", fontSize: 12 }}
                >
                  Duplicate
                </button>
                <button
                  onClick={() => {
                    const target = contextMenu.thread;
                    setContextMenu(null);
                    void navigator.clipboard?.writeText(target.workspacePath);
                  }}
                  style={{ ...sidebarRowButtonStyle, padding: "5px 8px", fontSize: 12 }}
                >
                  Copy Path
                </button>
                <div style={{ height: 1, background: "var(--x-l4)", margin: "2px 0" }} />
                <button
                  onClick={() => {
                    const target = contextMenu.thread;
                    setContextMenu(null);
                    onDeleteThread(target.id);
                  }}
                  style={{ ...sidebarRowButtonStyle, padding: "5px 8px", fontSize: 12, color: "var(--x-danger)" }}
                >
                  Delete
                </button>
              </div>
            )}
            {recentThreads.length > threadsLimit && (
              <button
                onClick={() => setThreadsLimit((n) => n + RECENTS_LIMIT)}
                style={{
                  ...sidebarRowButtonStyle,
                  fontSize: 12,
                  color: "var(--x-text-2)",
                  padding: "4px 6px",
                  gap: 6,
                }}
                title="Show more threads"
              >
                <span style={{ fontSize: 13, fontWeight: 600 }}>+</span>
                <span>More ({recentThreads.length - threadsLimit})</span>
              </button>
            )}
          </div>
        )}

      </section>

      <section ref={quickAccessRef} style={foldoutStyle(openMenu === "quick-access", true)} aria-label="Quick Access">
        <button
          type="button"
          onClick={() => toggleMenu("quick-access")}
          style={foldoutHeaderStyle}
          aria-expanded={openMenu === "quick-access"}
        >
          <span style={{ width: 8, display: "inline-flex", alignItems: "center", justifyContent: "center" }}>
            <Chevron expanded={openMenu === "quick-access"} />
          </span>
          <QuickAccessIcon />
          <span>Quick Access</span>
        </button>
        {openMenu === "quick-access" &&
          homeDir &&
          QUICK_ACCESS.map(({ label, folder, Icon }) => (
            <FileTreeNode
              key={label}
              depth={1}
              threadsVersion={threadsVersion}
              fsVersion={fsVersion}
              icon={<Icon />}
              entry={{ name: label, path: joinPath(homeDir, folder), is_dir: true, size: 0, modified_at: 0 }}
              onOpenFile={onOpenFile}
              onSelectThread={handleSelectThread}
              onNewThread={handleNewThread}
            />
          ))}
      </section>

      <section ref={thisPcRef} style={foldoutStyle(openMenu === "this-pc", false)} aria-label="This PC">
        <FileTree
          threadsVersion={threadsVersion}
          fsVersion={fsVersion}
          onOpenFile={onOpenFile}
          onSelectThread={handleSelectThread}
          onNewThread={handleNewThread}
          expanded={openMenu === "this-pc"}
          onToggle={() => toggleMenu("this-pc")}
        />
      </section>

      <div style={{ flexShrink: 0, borderTop: "1px solid var(--x-border)", padding: "6px 8px 0" }}>
        <ConnectorsMenu userId={userId} onOpenApp={onOpenApp} />
        <ActuatorsMenu onOpenApp={onOpenApp} />
      </div>
      <UserMenu
        username={username}
        phoneNumber={phoneNumber}
        onOpenSettings={onOpenSettings}
        onSwitchUser={onSwitchUser}
        onLogout={onLogout}
      />
    </aside>
  );
}
