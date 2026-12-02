import katexCss from "katex/dist/katex.min.css?inline";
import { useEffect, useState } from "react";
import MarkdownText, { renderMarkdownHtml } from "../components/MarkdownText";
import { fsRead, fsWrite, importOfficeToMarkdown } from "../lib/api";
import { publishAppContext, registerAppContentWriter } from "../lib/appContextBridge";
import { useShareSlot } from "../lib/shareView";
import ShareViewMenu from "../workspace/ShareViewMenu";
import { IconEdit, IconExitFullView, IconFullView, IconImport, IconOpen, IconPreview, IconSave, iconBtnStyle } from "../components/ToolbarIcon";

function textToBase64(text: string): string {
  const bytes = new TextEncoder().encode(text);
  let binary = "";
  const chunkSize = 0x8000;
  for (let i = 0; i < bytes.length; i += chunkSize) {
    binary += String.fromCharCode(...bytes.subarray(i, i + chunkSize));
  }
  return btoa(binary);
}

interface Props {
  tabId?: string;
  initialPath?: string | null;
  onFilePathChange?: (path: string) => void;
}

export default function MarkdownView({ tabId, initialPath, onFilePathChange }: Props) {
  const [path, setPath] = useState(initialPath ?? "");
  const [content, setContent] = useState("");
  const [mode, setMode] = useState<"edit" | "preview">("preview");
  const [fullView, setFullView] = useState(false);
  const [status, setStatus] = useState<{ text: string; isError?: boolean } | null>(null);

  function buildMdShareHtml(): string {
    const title = (path.trim() ? path.split(/[\\/]/).pop() : "Markdown") ?? "Markdown";
    const rendered = renderMarkdownHtml(content);
    return `<!doctype html>
<html>
<head>
<meta charset="utf-8" />
<title>${title.replace(/</g, "&lt;")}</title>
<style>
  ${katexCss}
  body { margin: 0; padding: 40px 56px; background: #14161c; color: #eaeef5; font-family: system-ui, -apple-system, sans-serif; line-height: 1.65; max-width: 960px; margin-inline: auto; }
  pre, code { background: #1f2430; border-radius: 6px; padding: 2px 6px; font-family: monospace; }
  pre { padding: 14px; overflow-x: auto; }
  table { border-collapse: collapse; width: 100%; }
  th, td { border: 1px solid #353b4a; padding: 8px 10px; }
</style>
</head>
<body><div id="xone-md-body">${rendered}</div>
<script>
  window.__xoneSetScroll = function(rx, ry) {
    var d = document.documentElement;
    d.scrollLeft = rx * Math.max(0, d.scrollWidth - d.clientWidth);
    d.scrollTop = ry * Math.max(0, d.scrollHeight - d.clientHeight);
  };
  window.__xoneSetHtml = function(html) {
    var el = document.getElementById('xone-md-body');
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

  // Registered here — on MarkdownView itself, not inside ShareViewMenu — so the Multi-Tab
  // Out-View slot survives MarkdownView's own re-renders (Full View's separate JSX branch
  // included). ShareViewMenu can legitimately unmount/remount as that branch switches; this
  // tab's slot must not vanish when it does.
  const { slotId, syncHtml, syncScroll } = useShareSlot(() => ({
    title: path.trim() ? path.split(/[\\/]/).pop() || "Markdown" : "Markdown",
    html: buildMdShareHtml(),
  }));

  useEffect(() => {
    publishAppContext(tabId, { file_path: path.trim() || null, content });
    syncHtml(renderMarkdownHtml(content));
  }, [tabId, path, content, syncHtml]);

  useEffect(() => {
    return registerAppContentWriter(tabId, (nextContent) => {
      setContent(nextContent);
      setStatus({ text: "Updated by Assistant." });
    });
  }, [tabId]);

  async function open(target: string) {
    let resolved = target.trim();
    if (!resolved) {
      const picked = await window.xone.selectFile();
      if (!picked) return;
      resolved = picked;
    }
    try {
      if (/\.(docx|pptx)$/i.test(resolved)) {
        const { markdown } = await importOfficeToMarkdown(resolved);
        setContent(markdown);
        setPath("");
        setMode("preview");
        setStatus({ text: `Imported ${resolved.split(/[\\/]/).pop() ?? resolved}` });
        return;
      }
      const result = await fsRead(resolved);
      setContent(result.content);
      setPath(result.path);
      onFilePathChange?.(result.path);
      setStatus(null);
    } catch (err) {
      setStatus({ text: err instanceof Error ? err.message : String(err), isError: true });
    }
  }

  async function importOffice() {
    const picked = await window.xone.selectFile();
    if (!picked) return;
    try {
      const { markdown } = await importOfficeToMarkdown(picked);
      setContent(markdown);
      setPath("");
      setMode("preview");
      setStatus({ text: `Imported ${picked.split(/[\\/]/).pop() ?? picked}` });
    } catch (err) {
      setStatus({ text: err instanceof Error ? err.message : String(err), isError: true });
    }
  }

  useEffect(() => {
    if (initialPath) void open(initialPath);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [initialPath]);

  async function save() {
    const target = path.trim();
    if (!target) {
      const saved = await window.xone.saveFile(
        "Untitled.md",
        `data:text/markdown;base64,${textToBase64(content)}`,
      );
      if (saved) {
        setPath(saved);
        onFilePathChange?.(saved);
        setStatus({ text: `Saved ${saved}` });
      }
      return;
    }
    try {
      await fsWrite(target, content);
      onFilePathChange?.(target);
      setStatus({ text: "Saved." });
    } catch (err) {
      setStatus({ text: err instanceof Error ? err.message : String(err), isError: true });
    }
  }

  function handlePreviewScroll(el: HTMLDivElement) {
    const maxX = el.scrollWidth - el.clientWidth;
    const maxY = el.scrollHeight - el.clientHeight;
    const rx = maxX > 0 ? el.scrollLeft / maxX : 0;
    const ry = maxY > 0 ? el.scrollTop / maxY : 0;
    syncScroll(rx, ry);
  }

  const shareMenu = (
    <ShareViewMenu
      slotId={slotId}
      path={path.trim() || null}
      iconOnly
      disabled={!content.trim()}
      getOutView={() => ({ title: path.trim() ? path.split(/[\\/]/).pop() || "Markdown" : "Markdown", html: buildMdShareHtml() })}
      onStarted={() => {
        setFullView(true);
      }}
    />
  );

  if (fullView) {
    return (
      <div style={{ display: "flex", flexDirection: "column", height: "100%", background: "var(--x-l1)", borderRadius: 6 }}>
        <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", padding: "6px 12px", borderBottom: "1px solid var(--x-border)" }}>
          <strong style={{ fontSize: 13 }}>{path.trim() || "Markdown Full View"}</strong>
          <div style={{ display: "flex", gap: 6, alignItems: "center" }}>
            <button
              onClick={() => {
                setFullView(false);
                setMode("edit");
              }}
              title="Edit Markdown"
              aria-label="Edit Markdown"
              style={iconBtnStyle}
            >
              <IconEdit />
            </button>
            {shareMenu}
            <button onClick={() => setFullView(false)} title="Exit Full View" aria-label="Exit Full View" style={iconBtnStyle}>
              <IconExitFullView />
            </button>
          </div>
        </div>
        <div
          onScroll={(e) => handlePreviewScroll(e.currentTarget)}
          style={{ flex: 1, overflow: "auto", padding: 24 }}
        >
          <MarkdownText text={content} />
        </div>
      </div>
    );
  }

  return (
    <div style={{ display: "flex", flexDirection: "column", height: "100%", maxWidth: 900 }}>
      <div style={{ display: "flex", gap: 6, marginBottom: 8, alignItems: "center" }}>
        <button onClick={() => open("")} title="Open" aria-label="Open" style={iconBtnStyle}>
          <IconOpen />
        </button>
        <button onClick={() => void importOffice()} title="Import DOCX / PPTX to Markdown" aria-label="Import DOCX or PPTX" style={iconBtnStyle}>
          <IconImport />
        </button>
        <button onClick={save} title="Save" aria-label="Save" style={iconBtnStyle}>
          <IconSave />
        </button>
        <button
          onClick={() => setMode(mode === "edit" ? "preview" : "edit")}
          title={mode === "edit" ? "Preview" : "Edit"}
          aria-label={mode === "edit" ? "Preview" : "Edit"}
          style={iconBtnStyle}
        >
          {mode === "edit" ? <IconPreview /> : <IconEdit />}
        </button>
        <button onClick={() => setFullView(true)} title="Full View" aria-label="Full View" style={iconBtnStyle}>
          <IconFullView />
        </button>
        {shareMenu}
      </div>
      {status && <p style={{ color: status.isError ? "var(--x-danger)" : "var(--x-success)", fontSize: 12 }}>{status.text}</p>}
      {mode === "edit" ? (
        <textarea
          value={content}
          onChange={(e) => setContent(e.target.value)}
          style={{ flex: 1, fontFamily: "monospace", fontSize: 13 }}
        />
      ) : (
        <div
          onScroll={(e) => handlePreviewScroll(e.currentTarget)}
          style={{ flex: 1, overflow: "auto", background: "var(--x-l1)", padding: 16, borderRadius: 6 }}
        >
          <MarkdownText text={content} />
        </div>
      )}
    </div>
  );
}
