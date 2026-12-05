import { closeBrackets, closeBracketsKeymap, autocompletion, completionKeymap } from "@codemirror/autocomplete";
import { defaultKeymap, history, historyKeymap, indentWithTab } from "@codemirror/commands";
import { cpp } from "@codemirror/lang-cpp";
import { css } from "@codemirror/lang-css";
import { html } from "@codemirror/lang-html";
import { java } from "@codemirror/lang-java";
import { javascript } from "@codemirror/lang-javascript";
import { json } from "@codemirror/lang-json";
import { markdown } from "@codemirror/lang-markdown";
import { php } from "@codemirror/lang-php";
import { python } from "@codemirror/lang-python";
import { rust } from "@codemirror/lang-rust";
import { sql } from "@codemirror/lang-sql";
import { xml } from "@codemirror/lang-xml";
import { yaml } from "@codemirror/lang-yaml";
import {
  bracketMatching,
  defaultHighlightStyle,
  foldGutter,
  foldKeymap,
  indentOnInput,
  syntaxHighlighting,
} from "@codemirror/language";
import { highlightSelectionMatches, openSearchPanel, search, searchKeymap } from "@codemirror/search";
import { Compartment, EditorState, type Extension } from "@codemirror/state";
import { oneDark } from "@codemirror/theme-one-dark";
import {
  EditorView,
  crosshairCursor,
  drawSelection,
  dropCursor,
  highlightActiveLine,
  highlightActiveLineGutter,
  highlightSpecialChars,
  keymap,
  lineNumbers,
  rectangularSelection,
} from "@codemirror/view";
import { useEffect, useRef, useState } from "react";
import { fsRead, fsWrite } from "../lib/api";
import { publishAppContext, registerAppContentWriter } from "../lib/appContextBridge";
import { useShareSlot } from "../lib/shareView";
import ShareViewMenu from "../workspace/ShareViewMenu";
import { IconExitFullView, IconFullView, IconNewFile, IconOpen, IconSave, IconSaveAs, ToolbarIcon, iconBtnStyle } from "../components/ToolbarIcon";

function escapeHtml(text: string): string {
  return text.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
}

function renderNotepadHtml(text: string): string {
  return `<pre style="margin:0;white-space:pre-wrap;word-break:break-word;font-family:ui-monospace,SFMono-Regular,Consolas,monospace;font-size:14px;line-height:1.6;">${escapeHtml(text)}</pre>`;
}

function baseName(p: string): string {
  return p.split(/[\\/]/).filter(Boolean).pop() ?? p;
}

function textToBase64(text: string): string {
  const bytes = new TextEncoder().encode(text);
  let binary = "";
  const chunkSize = 0x8000;
  for (let i = 0; i < bytes.length; i += chunkSize) {
    binary += String.fromCharCode(...bytes.subarray(i, i + chunkSize));
  }
  return btoa(binary);
}

function languageExtensionFor(name: string): Extension {
  const ext = name.split(".").pop()?.toLowerCase() ?? "";
  switch (ext) {
    case "js":
    case "jsx":
    case "mjs":
    case "cjs":
      return javascript({ jsx: true });
    case "ts":
    case "tsx":
      return javascript({ jsx: true, typescript: true });
    case "py":
      return python();
    case "html":
    case "htm":
      return html();
    case "css":
      return css();
    case "json":
      return json();
    case "md":
    case "markdown":
      return markdown();
    case "sql":
      return sql();
    case "c":
    case "h":
    case "cpp":
    case "hpp":
    case "cc":
    case "cxx":
      return cpp();
    case "rs":
      return rust();
    case "xml":
      return xml();
    case "yml":
    case "yaml":
      return yaml();
    case "java":
      return java();
    case "php":
      return php();
    default:
      return [];
  }
}

function sharedExtensions(): Extension[] {
  return [
    lineNumbers(),
    highlightActiveLineGutter(),
    highlightSpecialChars(),
    history(),
    foldGutter(),
    drawSelection(),
    dropCursor(),
    EditorState.allowMultipleSelections.of(true),
    indentOnInput(),
    syntaxHighlighting(defaultHighlightStyle, { fallback: true }),
    bracketMatching(),
    closeBrackets(),
    autocompletion(),
    rectangularSelection(),
    crosshairCursor(),
    highlightActiveLine(),
    highlightSelectionMatches(),
    search({ top: true }),
    EditorView.theme({
      "&": { height: "100%", fontSize: "13px" },
      ".cm-scroller": { fontFamily: "monospace" },
    }),
    keymap.of([
      indentWithTab,
      ...closeBracketsKeymap,
      ...defaultKeymap,
      ...searchKeymap,
      ...historyKeymap,
      ...foldKeymap,
      ...completionKeymap,
    ]),
  ];
}

const NOTEPAD_THEME_KEY = "xone.notepad.theme";

function editorThemeExtension(theme: "dark" | "light"): Extension {
  if (theme === "dark") return oneDark;
  return EditorView.theme(
    {
      "&": { backgroundColor: "#ffffff", color: "#1f2328" },
      ".cm-gutters": { backgroundColor: "#f6f8fa", color: "#6e7781", borderRight: "1px solid #d0d7de" },
      ".cm-activeLineGutter": { backgroundColor: "#eaeef2" },
      ".cm-activeLine": { backgroundColor: "#f6f8fa" },
      ".cm-cursor": { borderLeftColor: "#1f2328" },
    },
    { dark: false },
  );
}

interface Props {
  tabId?: string;
  initialPath?: string | null;
  isActive?: boolean;
  onNewTab?: () => void;
  onFilePathChange?: (path: string) => void;
  onDirtyChange?: (dirty: boolean) => void;
}

export default function NotepadView({
  tabId,
  initialPath = null,
  isActive = true,
  onNewTab,
  onFilePathChange,
  onDirtyChange,
}: Props = {}) {
  const viewRef = useRef<EditorView | null>(null);
  const containerRef = useRef<HTMLDivElement | null>(null);
  const wrapCompartmentRef = useRef(new Compartment());
  const langCompartmentRef = useRef(new Compartment());
  const themeCompartmentRef = useRef(new Compartment());
  const savedDocRef = useRef("");

  const [filePath, setFilePath] = useState<string | null>(initialPath);
  const [dirty, setDirty] = useState(false);
  const [cursor, setCursor] = useState({ line: 1, col: 1 });
  const [charCount, setCharCount] = useState(0);
  const [wordWrap, setWordWrap] = useState(false);
  const [editorTheme, setEditorTheme] = useState<"dark" | "light">(() =>
    localStorage.getItem(NOTEPAD_THEME_KEY) === "dark" ? "dark" : "light",
  );
  const [fullView, setFullView] = useState(false);
  const [status, setStatus] = useState<string | null>(null);

  function buildNotepadShareHtml(): string {
    const text = viewRef.current?.state.doc.toString() ?? "";
    const title = (filePath ? baseName(filePath) : "Notepad").replace(/</g, "&lt;");
    return `<!doctype html>
<html>
<head>
<meta charset="utf-8" />
<title>${title}</title>
<style>
  body { margin: 0; padding: 32px 44px; background: ${editorTheme === "dark" ? "#14161c" : "#ffffff"}; color: ${editorTheme === "dark" ? "#eaeef5" : "#1f2328"}; font-family: ui-monospace, SFMono-Regular, Consolas, monospace; }
</style>
</head>
<body><div id="xone-notepad-body">${renderNotepadHtml(text)}</div>
<script>
  window.__xoneSetScroll = function(rx, ry) {
    var d = document.documentElement;
    d.scrollLeft = rx * Math.max(0, d.scrollWidth - d.clientWidth);
    d.scrollTop = ry * Math.max(0, d.scrollHeight - d.clientHeight);
  };
  window.__xoneSetHtml = function(html) {
    var el = document.getElementById('xone-notepad-body');
    if (el) el.innerHTML = html;
  };
  window.addEventListener('message', function(e) {
    var d = e.data;
    if (!d || typeof d !== 'object') return;
    if (d.type === 'xone-html') window.__xoneSetHtml(d.html);
    else if (d.type === 'xone-scroll') window.__xoneSetScroll(d.rx || 0, d.ry || 0);
  });
</script>
</body>
</html>`;
  }

  // Registered here — on NotepadView itself, not inside ShareViewMenu — so the Multi-Tab Out-View
  // slot survives NotepadView's own re-renders (Full View included). ShareViewMenu can legitimately
  // unmount/remount as its surrounding JSX branch changes; this tab's slot must not vanish when it does.
  const { slotId, syncHtml, syncScroll } = useShareSlot(() => ({
    title: filePath ? baseName(filePath) : "Notepad",
    html: buildNotepadShareHtml(),
  }));

  const onDirtyRef = useRef(onDirtyChange);
  onDirtyRef.current = onDirtyChange;

  function updateDirty(next: boolean) {
    setDirty((prev) => {
      if (prev !== next) onDirtyRef.current?.(next);
      return next;
    });
  }

  useEffect(() => {
    if (!containerRef.current) return;
    const state = EditorState.create({
      doc: "",
      extensions: [
        ...sharedExtensions(),
        themeCompartmentRef.current.of(editorThemeExtension(editorTheme)),
        langCompartmentRef.current.of([]),
        wrapCompartmentRef.current.of([]),
        EditorView.updateListener.of((update) => {
          if (update.docChanged) {
            const text = update.state.doc.toString();
            updateDirty(text !== savedDocRef.current);
            publishAppContext(tabId, { content: text });
            syncHtml(renderNotepadHtml(text));
          }
          if (update.docChanged || update.selectionSet) {
            const head = update.state.selection.main.head;
            const line = update.state.doc.lineAt(head);
            setCursor({ line: line.number, col: head - line.from + 1 });
            setCharCount(update.state.doc.length);
          }
        }),
      ],
    });
    const view = new EditorView({ state, parent: containerRef.current });
    viewRef.current = view;
    const onScroll = () => {
      const scroller = view.scrollDOM;
      const maxX = scroller.scrollWidth - scroller.clientWidth;
      const maxY = scroller.scrollHeight - scroller.clientHeight;
      syncScroll(maxX > 0 ? scroller.scrollLeft / maxX : 0, maxY > 0 ? scroller.scrollTop / maxY : 0);
    };
    view.scrollDOM.addEventListener("scroll", onScroll, { passive: true });
    publishAppContext(tabId, { file_path: initialPath, content: "" });
    const unregWriter = registerAppContentWriter(tabId, (nextContent) => {
      view.dispatch({
        changes: { from: 0, to: view.state.doc.length, insert: nextContent },
      });
      publishAppContext(tabId, { content: nextContent });
      setStatus("Updated by Assistant.");
    });
    return () => {
      view.scrollDOM.removeEventListener("scroll", onScroll);
      unregWriter();
      view.destroy();
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [tabId]);

  async function loadPath(path: string) {
    try {
      const { content } = await fsRead(path, "utf-8");
      savedDocRef.current = content;
      setFilePath(path);
      onFilePathChange?.(path);
      updateDirty(false);
      setStatus(null);
      if (viewRef.current) {
        viewRef.current.dispatch({
          changes: { from: 0, to: viewRef.current.state.doc.length, insert: content },
          effects: langCompartmentRef.current.reconfigure(languageExtensionFor(path)),
        });
        setCharCount(content.length);
        setCursor({ line: 1, col: 1 });
        viewRef.current.focus();
      }
    } catch (err) {
      setStatus(err instanceof Error ? err.message : String(err));
    }
  }

  useEffect(() => {
    if (initialPath) void loadPath(initialPath);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [initialPath]);

  async function openFile() {
    const path = await window.xone.selectFile();
    if (path) await loadPath(path);
  }

  async function saveAs() {
    if (!viewRef.current) return;
    const text = viewRef.current.state.doc.toString();
    const saved = await window.xone.saveFile(
      filePath ? baseName(filePath) : "Untitled.txt",
      `data:text/plain;base64,${textToBase64(text)}`,
    );
    if (saved) {
      savedDocRef.current = text;
      setFilePath(saved);
      onFilePathChange?.(saved);
      updateDirty(false);
      viewRef.current.dispatch({
        effects: langCompartmentRef.current.reconfigure(languageExtensionFor(saved)),
      });
      setStatus(`Saved ${saved}`);
    }
  }

  async function save() {
    if (!viewRef.current) return;
    if (!filePath) {
      await saveAs();
      return;
    }
    const text = viewRef.current.state.doc.toString();
    try {
      await fsWrite(filePath, text, "utf-8");
      savedDocRef.current = text;
      updateDirty(false);
      setStatus(`Saved ${filePath}`);
    } catch (err) {
      setStatus(err instanceof Error ? err.message : String(err));
    }
  }

  function toggleWordWrap(next: boolean) {
    setWordWrap(next);
    viewRef.current?.dispatch({
      effects: wrapCompartmentRef.current.reconfigure(next ? EditorView.lineWrapping : []),
    });
  }

  useEffect(() => {
    if (!isActive) return;
    function onKeyDown(e: KeyboardEvent) {
      const mod = e.ctrlKey || e.metaKey;
      if (!mod) return;
      if (e.key === "s") {
        e.preventDefault();
        void save();
      } else if (e.key === "n" && onNewTab) {
        e.preventDefault();
        onNewTab();
      } else if (e.key === "o") {
        e.preventDefault();
        void openFile();
      }
    }
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [isActive, filePath]);

  return (
    <div style={{ display: "flex", flexDirection: "column", height: "100%" }}>
      <div style={{ display: "flex", gap: 6, flexShrink: 0, marginBottom: 8, flexWrap: "wrap", alignItems: "center" }}>
        {onNewTab && (
          <button onClick={onNewTab} title="New tab" aria-label="New tab" style={iconBtnStyle}>
            <IconNewFile />
          </button>
        )}
        <button onClick={() => void openFile()} title="Open…" aria-label="Open" style={iconBtnStyle}>
          <IconOpen />
        </button>
        <button onClick={() => void save()} title="Save" aria-label="Save" style={iconBtnStyle}>
          <IconSave />
        </button>
        <button onClick={() => void saveAs()} title="Save As…" aria-label="Save As" style={iconBtnStyle}>
          <IconSaveAs />
        </button>
        <span style={{ width: 1, height: 20, background: "var(--x-l4)" }} />
        <button
          type="button"
          onClick={() => toggleWordWrap(!wordWrap)}
          title={wordWrap ? "Word wrap: On" : "Word wrap: Off"}
          aria-label="Toggle word wrap"
          style={{ ...iconBtnStyle, background: wordWrap ? "#2b528c" : undefined }}
        >
          <ToolbarIcon>
            <line x1="3" y1="6" x2="21" y2="6" />
            <path d="M3 12h15a3 3 0 1 1 0 6h-4" />
            <polyline points="16 16 14 18 16 20" />
            <line x1="3" y1="18" x2="10" y2="18" />
          </ToolbarIcon>
        </button>
        <button
          onClick={() => viewRef.current && openSearchPanel(viewRef.current)}
          title="Find / Replace"
          aria-label="Find and Replace"
          style={iconBtnStyle}
        >
          <ToolbarIcon>
            <circle cx="11" cy="11" r="8" />
            <line x1="21" y1="21" x2="16.65" y2="16.65" />
          </ToolbarIcon>
        </button>
        <button
          type="button"
          onClick={() => {
            const next = editorTheme === "dark" ? "light" : "dark";
            setEditorTheme(next);
            localStorage.setItem(NOTEPAD_THEME_KEY, next);
            viewRef.current?.dispatch({
              effects: themeCompartmentRef.current.reconfigure(editorThemeExtension(next)),
            });
          }}
          title={editorTheme === "dark" ? "Background: Dark (switch to Light)" : "Background: Light (switch to Dark)"}
          aria-label="Toggle Notepad background theme"
          style={iconBtnStyle}
        >
          {editorTheme === "dark" ? (
            <ToolbarIcon>
              <circle cx="12" cy="12" r="4" />
              <path d="M12 2v2M12 20v2M4.93 4.93l1.41 1.41M17.66 17.66l1.41 1.41M2 12h2M20 12h2M4.93 19.07l1.41-1.41M17.66 6.34l1.41-1.41" />
            </ToolbarIcon>
          ) : (
            <ToolbarIcon>
              <path d="M21 12.79A9 9 0 1 1 11.21 3 7 7 0 0 0 21 12.79z" />
            </ToolbarIcon>
          )}
        </button>
        <span style={{ width: 1, height: 20, background: "var(--x-l4)" }} />
        <button
          onClick={() => setFullView((f) => !f)}
          title={fullView ? "Exit Full View" : "Full View"}
          aria-label={fullView ? "Exit Full View" : "Full View"}
          style={iconBtnStyle}
        >
          {fullView ? <IconExitFullView /> : <IconFullView />}
        </button>
        <ShareViewMenu
          slotId={slotId}
          path={filePath}
          iconOnly
          getOutView={() => ({ title: filePath ? baseName(filePath) : "Notepad", html: buildNotepadShareHtml() })}
          onStarted={() => {
            setFullView(true);
          }}
        />
      </div>

      {!fullView && status && <p style={{ fontSize: 12, color: "var(--x-success)", flexShrink: 0, margin: "0 0 6px" }}>{status}</p>}

      <div
        ref={containerRef}
        style={{ flex: 1, minHeight: 0, border: "1px solid var(--x-border)", borderRadius: 6, overflow: "hidden" }}
      />

      {!fullView && (
        <div style={{ flexShrink: 0, fontSize: 11, color: "var(--x-muted)", padding: "4px 2px" }}>
          {filePath ?? "Untitled"} · Line {cursor.line}, Col {cursor.col} · {charCount} chars
          {dirty ? " · unsaved" : ""}
        </div>
      )}
    </div>
  );
}
