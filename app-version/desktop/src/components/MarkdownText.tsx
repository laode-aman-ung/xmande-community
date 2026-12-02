import katex from "katex";
import "katex/dist/katex.min.css";
import { marked } from "marked";
import { type CSSProperties, type MouseEvent } from "react";
import { requestOpenAppFile, requestOpenBrowserUrl } from "../lib/uiEvents";

const BLOCKED_HTML_TAGS = new Set([
  "script",
  "iframe",
  "object",
  "embed",
  "style",
  "link",
  "meta",
  "base",
  "form",
]);

/** Lightweight DOM sanitizer for Markdown-rendered HTML before injecting into the DOM. */
export function sanitizeHtml(rawHtml: string): string {
  const doc = new DOMParser().parseFromString(rawHtml, "text/html");
  const walk = (node: Element) => {
    for (const child of Array.from(node.children)) {
      if (BLOCKED_HTML_TAGS.has(child.tagName.toLowerCase())) {
        child.remove();
        continue;
      }
      for (const attr of Array.from(child.attributes)) {
        const name = attr.name.toLowerCase();
        const val = attr.value.trim().toLowerCase();
        if (name.startsWith("on") || name === "srcdoc") {
          child.removeAttribute(attr.name);
        } else if (
          (name === "href" || name === "src" || name === "xlink:href") &&
          (val.startsWith("javascript:") || val.startsWith("vbscript:") || val.startsWith("data:text/html"))
        ) {
          child.removeAttribute(attr.name);
        }
      }
      walk(child);
    }
  };
  walk(doc.body);
  linkifyPathsAndUrls(doc);
  return doc.body.innerHTML;
}

const FILE_EXT =
  "(?:md|markdown|pdf|xlsx|xls|xlsm|csv|docx|doc|pptx|ppt|txt|json|py|ts|tsx|js|jsx|html|css|png|jpg|jpeg|webp|gif|svg|mp4|mkv|webm|mov|mp3|wav|m4a|zip)";

const LINK_OR_PATH_RE = new RegExp(
  `(https?:\\/\\/[^\\s<>"'\`]+|file:\\/\\/\\/[^\\s<>"'\`]+|[A-Za-z]:[\\\\/][^\\s<>"'\`|?*]+|\\/(?:Users|home|tmp|var|opt|mnt)\\/[^\\s<>"'\`|?*]+\\.[A-Za-z0-9]{1,8}|\\b[A-Za-z0-9_][A-Za-z0-9_.+-]{1,120}\\.${FILE_EXT}\\b)`,
  "gi",
);

function trimTrailingPunctuation(raw: string): { core: string; tail: string } {
  let core = raw;
  let tail = "";
  while (core.length > 1 && /[.,;:!?)]$/.test(core)) {
    if (core.endsWith(")") && (core.match(/\(/g)?.length ?? 0) >= (core.match(/\)/g)?.length ?? 0)) {
      break;
    }
    tail = core.slice(-1) + tail;
    core = core.slice(0, -1);
  }
  return { core, tail };
}

function fileUrlToLocalPath(raw: string): string {
  try {
    const u = new URL(raw);
    let p = decodeURIComponent(u.pathname);
    if (/^\/[A-Za-z]:/.test(p)) p = p.slice(1);
    return p;
  } catch {
    return raw.replace(/^file:\/\/\/?/i, "");
  }
}

function localPathToFileUrl(localPath: string): string {
  const normalized = localPath.replace(/\\/g, "/");
  const prefix = normalized.startsWith("/") ? "file://" : "file:///";
  return encodeURI(prefix + normalized).replace(/#/g, "%23").replace(/\?/g, "%3F");
}

function createClickableAnchor(doc: Document, core: string): HTMLAnchorElement {
  const a = doc.createElement("a");
  a.textContent = core;
  a.style.color = "var(--x-success, #188038)";
  a.style.textDecoration = "underline";
  a.style.cursor = "pointer";
  if (/^https?:\/\//i.test(core)) {
    a.setAttribute("href", core);
  } else {
    const localPath = /^file:\/\//i.test(core) ? fileUrlToLocalPath(core) : core;
    a.setAttribute("href", localPathToFileUrl(localPath));
    a.setAttribute("data-xone-path", localPath);
  }
  return a;
}

function linkifyPathsAndUrls(doc: Document): void {
  const walker = doc.createTreeWalker(doc.body, NodeFilter.SHOW_TEXT);
  const textNodes: Text[] = [];
  let n = walker.nextNode();
  while (n) {
    const parent = n.parentElement;
    if (
      parent &&
      !parent.closest("a, pre, .katex") &&
      n.nodeValue &&
      LINK_OR_PATH_RE.test(n.nodeValue)
    ) {
      LINK_OR_PATH_RE.lastIndex = 0;
      textNodes.push(n as Text);
    }
    n = walker.nextNode();
  }

  for (const node of textNodes) {
    const text = node.nodeValue ?? "";
    LINK_OR_PATH_RE.lastIndex = 0;
    const frag = doc.createDocumentFragment();
    let lastIdx = 0;
    let match: RegExpExecArray | null;
    while ((match = LINK_OR_PATH_RE.exec(text)) !== null) {
      if (match.index > lastIdx) {
        frag.appendChild(doc.createTextNode(text.slice(lastIdx, match.index)));
      }
      const { core, tail } = trimTrailingPunctuation(match[0]);
      frag.appendChild(createClickableAnchor(doc, core));
      if (tail) frag.appendChild(doc.createTextNode(tail));
      lastIdx = match.index + match[0].length;
    }
    if (lastIdx < text.length) {
      frag.appendChild(doc.createTextNode(text.slice(lastIdx)));
    }
    node.parentNode?.replaceChild(frag, node);
  }
}

function renderLatexWithPlaceholders(text: string): { text: string; slots: string[] } {
  const slots: string[] = [];
  const stash = (html: string) => {
    const idx = slots.length;
    slots.push(html);
    return `\u0000XONE_MATH_${idx}\u0000`;
  };

  // Temporarily protect fenced & inline code blocks from math parsing.
  const codeSlots: string[] = [];
  let work = text.replace(/```[\s\S]*?```|`[^`\n]+`/g, (m) => {
    const idx = codeSlots.length;
    codeSlots.push(m);
    return `\u0000XONE_CODE_${idx}\u0000`;
  });

  // Display math: $$...$$ and \[...\]
  work = work.replace(/\$\$([\s\S]+?)\$\$/g, (_m, expr: string) =>
    stash(katex.renderToString(expr.trim(), { displayMode: true, throwOnError: false })),
  );
  work = work.replace(/\\\[([\s\S]+?)\\\]/g, (_m, expr: string) =>
    stash(katex.renderToString(expr.trim(), { displayMode: true, throwOnError: false })),
  );

  // Inline math: $...$ (single line, non-empty, not escaped) and \(...\)
  work = work.replace(/(?<!\\)\$(?!\s)([^$\n]+?)(?<!\s)\$/g, (_m, expr: string) =>
    stash(katex.renderToString(expr.trim(), { displayMode: false, throwOnError: false })),
  );
  work = work.replace(/\\\((.+?)\\\)/g, (_m, expr: string) =>
    stash(katex.renderToString(expr.trim(), { displayMode: false, throwOnError: false })),
  );

  // Restore code blocks before marked.parse runs.
  work = work.replace(/\u0000XONE_CODE_(\d+)\u0000/g, (_m, i: string) => codeSlots[Number(i)] ?? "");
  return { text: work, slots };
}

export function renderMarkdownHtml(text: string): string {
  const { text: prepped, slots } = renderLatexWithPlaceholders(text);
  let html = marked.parse(prepped, { breaks: true, gfm: true }) as string;
  html = html.replace(/\u0000XONE_MATH_(\d+)\u0000/g, (_m, i: string) => slots[Number(i)] ?? "");
  return sanitizeHtml(html);
}

interface Props {
  text: string;
  className?: string;
  style?: CSSProperties;
  baseDir?: string;
}

function resolveRelativePath(rel: string, baseDir?: string): string {
  if (!baseDir || /^[A-Za-z]:[\\/]/.test(rel) || rel.startsWith("/")) return rel;
  const sep = baseDir.includes("\\") ? "\\" : "/";
  const cleanBase = baseDir.replace(/[\\/]+$/, "");
  const cleanRel = rel.replace(/^[.\\/]+/, "");
  return `${cleanBase}${sep}${cleanRel}`;
}

export default function MarkdownText({ text, className = "xone-md", style, baseDir }: Props) {
  const html = renderMarkdownHtml(text);

  function handleClick(e: MouseEvent<HTMLDivElement>) {
    const anchor = (e.target as HTMLElement | null)?.closest("a");
    if (!anchor) return;
    const dataPath = anchor.getAttribute("data-xone-path");
    const href = anchor.getAttribute("href") ?? "";
    if (dataPath) {
      e.preventDefault();
      requestOpenAppFile(resolveRelativePath(dataPath, baseDir));
      return;
    }
    if (/^file:\/\//i.test(href)) {
      e.preventDefault();
      requestOpenAppFile(resolveRelativePath(fileUrlToLocalPath(href), baseDir));
      return;
    }
    if (/^https?:\/\//i.test(href)) {
      e.preventDefault();
      requestOpenBrowserUrl(href);
      return;
    }
    if (href) {
      e.preventDefault();
      requestOpenAppFile(resolveRelativePath(decodeURIComponent(href), baseDir));
    }
  }

  return <div className={className} style={style} onClick={handleClick} dangerouslySetInnerHTML={{ __html: html }} />;
}
