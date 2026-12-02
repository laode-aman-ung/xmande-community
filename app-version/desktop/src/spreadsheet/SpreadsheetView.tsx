import { type CSSProperties, useEffect, useMemo, useState } from "react";
import { type SheetCell, readSheet, writeSheet } from "../lib/api";
import { publishAppContext, registerAppContentWriter } from "../lib/appContextBridge";
import { useShareSlot } from "../lib/shareView";
import ShareViewMenu from "../workspace/ShareViewMenu";
import { IconExitFullView, IconFullView, IconNewFile, IconOpen, IconSave, IconSaveAs, ToolbarIcon, iconBtnStyle } from "../components/ToolbarIcon";
import { type Grid, colName, evaluateGrid } from "./formula";

function escapeHtml(text: string): string {
  return text.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
}

function renderSheetTableHtml(grid: Grid, values: string[][]): string {
  let maxR = -1;
  let maxC = -1;
  grid.forEach((row, r) =>
    row.forEach((cell, c) => {
      if (cell.trim() || (values[r]?.[c] ?? "").trim()) {
        maxR = Math.max(maxR, r);
        maxC = Math.max(maxC, c);
      }
    }),
  );
  const rows = Math.max(10, maxR + 1);
  const cols = Math.max(6, maxC + 1);
  const headerCells = Array.from({ length: cols }, (_, c) => `<th>${colName(c)}</th>`).join("");
  const bodyRows = Array.from({ length: rows }, (_, r) => {
    const tds = Array.from({ length: cols }, (_, c) => {
      const val = values[r]?.[c] ?? "";
      const isNum = val !== "" && !Number.isNaN(Number(val));
      const isErr = val.startsWith("#");
      const cls = isErr ? ' class="err"' : isNum ? ' class="num"' : "";
      return `<td${cls}>${escapeHtml(val)}</td>`;
    }).join("");
    return `<tr><td class="rh">${r + 1}</td>${tds}</tr>`;
  }).join("");
  return `<table><thead><tr><th class="rh"></th>${headerCells}</tr></thead><tbody>${bodyRows}</tbody></table>`;
}

const DEFAULT_ROWS = 40;
const DEFAULT_COLS = 12;
const SHEET_FILTERS = [
  { name: "Excel workbook", extensions: ["xlsx"] },
  { name: "CSV", extensions: ["csv"] },
];

function emptyGrid(rows = DEFAULT_ROWS, cols = DEFAULT_COLS): Grid {
  return Array.from({ length: rows }, () => Array.from({ length: cols }, () => ""));
}

/** Pad to at least the default size (plus a little room) so a small file is still editable. */
function toGrid(rows: SheetCell[][]): Grid {
  const width = Math.max(DEFAULT_COLS, ...rows.map((r) => r.length + 2));
  const height = Math.max(DEFAULT_ROWS, rows.length + 10);
  return Array.from({ length: height }, (_, r) => Array.from({ length: width }, (_, c) => String(rows[r]?.[c] ?? "")));
}

/** Trim empty trailing rows/columns and turn numeric text back into numbers. */
function toRows(grid: Grid): SheetCell[][] {
  let lastRow = -1;
  let lastCol = -1;
  grid.forEach((row, r) =>
    row.forEach((cell, c) => {
      if (cell.trim()) {
        lastRow = Math.max(lastRow, r);
        lastCol = Math.max(lastCol, c);
      }
    }),
  );
  return grid.slice(0, lastRow + 1).map((row) =>
    row.slice(0, lastCol + 1).map((cell) => (cell.trim() !== "" && !cell.startsWith("=") && !Number.isNaN(Number(cell)) ? Number(cell) : cell)),
  );
}

const CELL_WIDTH = 110;
const ROW_HEADER_WIDTH = 44;

const cellBase: CSSProperties = {
  width: CELL_WIDTH,
  height: 26,
  border: "1px solid var(--x-border)",
  padding: 0,
};

interface Props {
  tabId?: string;
  initialPath?: string | null;
  onFilePathChange?: (path: string) => void;
}

export default function SpreadsheetView({ tabId = "spreadsheet", initialPath = null, onFilePathChange }: Props = {}) {
  const [grid, setGrid] = useState<Grid>(() => emptyGrid());
  const [sheets, setSheets] = useState<{ name: string; rows: SheetCell[][] }[]>([]);
  const [sheetName, setSheetName] = useState("Sheet1");
  const [path, setPath] = useState<string | null>(initialPath);
  const [focus, setFocus] = useState<[number, number] | null>(null);
  const [fullView, setFullView] = useState(false);
  const [status, setStatus] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const values = useMemo(() => evaluateGrid(grid), [grid]);

  async function loadPath(chosen: string) {
    setError(null);
    try {
      const loaded = await readSheet(chosen);
      setSheets(loaded);
      setSheetName(loaded[0]?.name ?? "Sheet1");
      setGrid(toGrid(loaded[0]?.rows ?? []));
      setPath(chosen);
      onFilePathChange?.(chosen);
      setStatus(null);
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    }
  }

  useEffect(() => {
    if (initialPath) void loadPath(initialPath);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [initialPath]);

  useEffect(() => {
    const csvSummary = toRows(grid)
      .map((row) => row.map((c) => String(c ?? "")).join("\t"))
      .join("\n");
    publishAppContext(tabId, { file_path: path, content: csvSummary });
  }, [tabId, path, grid]);

  useEffect(() => {
    return registerAppContentWriter(tabId, (nextContent) => {
      const rows = nextContent
        .split(/\r?\n/)
        .filter((line) => line.length > 0)
        .map((line) => line.split(line.includes("\t") ? "\t" : ","));
      setGrid(toGrid(rows));
      setStatus("Updated by Assistant.");
    });
  }, [tabId]);

  function buildSheetShareHtml(): string {
    const title = (path ? path.split(/[\\/]/).pop() || sheetName : sheetName || "Spreadsheet").replace(/</g, "&lt;");
    return `<!doctype html>
<html>
<head>
<meta charset="utf-8" />
<title>${title}</title>
<style>
  body { margin: 0; padding: 24px; background: #14161c; color: #eaeef5; font-family: system-ui, -apple-system, sans-serif; }
  table { border-collapse: collapse; font-size: 13px; width: max-content; min-width: 100%; }
  th, td { border: 1px solid #2e3442; padding: 5px 10px; min-width: 90px; height: 26px; }
  th { background: #1d222d; color: #b8c2d6; font-weight: 600; position: sticky; top: 0; }
  td.rh, th.rh { background: #1d222d; color: #8c96ab; text-align: center; min-width: 38px; width: 38px; }
  td.num { text-align: right; font-variant-numeric: tabular-nums; }
  td.err { color: #f87171; }
</style>
</head>
<body><div id="xone-sheet-body">${renderSheetTableHtml(grid, values)}</div>
<script>
  window.__xoneSetScroll = function(rx, ry) {
    var d = document.documentElement;
    d.scrollLeft = rx * Math.max(0, d.scrollWidth - d.clientWidth);
    d.scrollTop = ry * Math.max(0, d.scrollHeight - d.clientHeight);
  };
  window.__xoneSetHtml = function(html) {
    var el = document.getElementById('xone-sheet-body');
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

  // Registered here — on SpreadsheetView itself, not inside ShareViewMenu — so the Multi-Tab
  // Out-View slot survives SpreadsheetView's own re-renders instead of depending on
  // ShareViewMenu's own mount lifetime.
  const { slotId, syncHtml, syncScroll } = useShareSlot(() => ({
    title: (path ? path.split(/[\\/]/).pop() || sheetName : sheetName || "Spreadsheet"),
    html: buildSheetShareHtml(),
  }));

  useEffect(() => {
    syncHtml(renderSheetTableHtml(grid, values));
  }, [grid, values, syncHtml]);

  function handleTableScroll(el: HTMLDivElement) {
    const maxX = el.scrollWidth - el.clientWidth;
    const maxY = el.scrollHeight - el.clientHeight;
    syncScroll(maxX > 0 ? el.scrollLeft / maxX : 0, maxY > 0 ? el.scrollTop / maxY : 0);
  }

  function setCell(r: number, c: number, value: string) {
    setGrid((prev) => prev.map((row, ri) => (ri === r ? row.map((cell, ci) => (ci === c ? value : cell)) : row)));
  }

  async function open() {
    const chosen = await window.xone.selectFile();
    if (chosen) await loadPath(chosen);
  }

  async function save(saveAs = false) {
    let target = path;
    if (saveAs || !target || !/\.(xlsx|xlsm|csv|tsv)$/i.test(target)) {
      target = await window.xone.selectSavePath(`${sheetName || "spreadsheet"}.xlsx`, SHEET_FILTERS);
      if (!target) return;
    }
    try {
      await writeSheet(target, toRows(grid), sheetName);
      setPath(target);
      onFilePathChange?.(target);
      setStatus(`Saved to ${target}`);
      setError(null);
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    }
  }

  const cols = grid[0]?.length ?? DEFAULT_COLS;
  const focusedRaw = focus ? grid[focus[0]][focus[1]] : "";

  return (
    <div style={{ display: "flex", flexDirection: "column", gap: 10, height: "100%", minHeight: 400 }}>
      <div style={{ display: "flex", gap: 6, alignItems: "center", flexWrap: "wrap" }}>
        <button
          onClick={() => {
            setGrid(emptyGrid());
            setSheets([]);
            setSheetName("Sheet1");
            setPath(null);
            setStatus(null);
          }}
          title="New spreadsheet"
          aria-label="New spreadsheet"
          style={iconBtnStyle}
        >
          <IconNewFile />
        </button>
        <button onClick={open} title="Open…" aria-label="Open" style={iconBtnStyle}>
          <IconOpen />
        </button>
        <button onClick={() => void save()} title="Save" aria-label="Save" style={iconBtnStyle}>
          <IconSave />
        </button>
        <button onClick={() => void save(true)} title="Save As…" aria-label="Save As" style={iconBtnStyle}>
          <IconSaveAs />
        </button>
        <span style={{ width: 1, height: 20, background: "var(--x-l4)" }} />
        <button onClick={() => setGrid((g) => [...g, ...emptyGrid(10, cols)])} title="Add 10 rows" aria-label="Add rows" style={iconBtnStyle}>
          <ToolbarIcon>
            <rect x="3" y="4" width="18" height="10" rx="1" />
            <line x1="12" y1="17" x2="12" y2="21" />
            <line x1="10" y1="19" x2="14" y2="19" />
          </ToolbarIcon>
        </button>
        <button onClick={() => setGrid((g) => g.map((row) => [...row, ""]))} title="Add column" aria-label="Add column" style={iconBtnStyle}>
          <ToolbarIcon>
            <rect x="3" y="3" width="10" height="18" rx="1" />
            <line x1="18" y1="10" x2="18" y2="14" />
            <line x1="16" y1="12" x2="20" y2="12" />
          </ToolbarIcon>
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
          path={path}
          iconOnly
          getOutView={() => ({ title: path ? path.split(/[\\/]/).pop() || sheetName : sheetName || "Spreadsheet", html: buildSheetShareHtml() })}
          onStarted={() => {
            setFullView(true);
          }}
        />
        {sheets.length > 1 && (
          <select
            value={sheetName}
            onChange={(e) => {
              const s = sheets.find((x) => x.name === e.target.value);
              if (s) {
                setSheetName(s.name);
                setGrid(toGrid(s.rows));
              }
            }}
            title="Sheet (Save writes only the sheet shown)"
          >
            {sheets.map((s) => (
              <option key={s.name}>{s.name}</option>
            ))}
          </select>
        )}
        <span style={{ fontSize: 12, color: "var(--x-muted)", overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap", minWidth: 0, flex: 1 }}>
          {path ?? "Unsaved spreadsheet"}
        </span>
      </div>

      {!fullView && (
        <div style={{ display: "flex", gap: 8, alignItems: "center" }}>
          <span style={{ fontSize: 12, color: "var(--x-muted)", width: 48 }}>{focus ? `${colName(focus[1])}${focus[0] + 1}` : ""}</span>
          <input
            style={{ flex: 1, minWidth: 0, fontFamily: "monospace" }}
            placeholder="Select a cell — formulas start with =, e.g. =SUM(B2:B10)"
            value={focusedRaw}
            disabled={!focus}
            onChange={(e) => focus && setCell(focus[0], focus[1], e.target.value)}
          />
        </div>
      )}
      {!fullView && error && <p style={{ color: "var(--x-danger)", fontSize: 12, margin: 0 }}>{error}</p>}
      {!fullView && status && <p style={{ color: "var(--x-success)", fontSize: 12, margin: 0 }}>{status}</p>}

      <div
        onScroll={(e) => handleTableScroll(e.currentTarget)}
        style={{ flex: 1, minHeight: 0, overflow: "auto", border: "1px solid var(--x-border)", borderRadius: 8 }}
      >
        {/* Fixed layout needs an explicit width, or the columns get squeezed to fit the pane. */}
        <table style={{ borderCollapse: "collapse", fontSize: 13, tableLayout: "fixed", width: ROW_HEADER_WIDTH + cols * CELL_WIDTH }}>
          <thead>
            <tr>
              <th style={{ ...cellBase, width: ROW_HEADER_WIDTH, position: "sticky", top: 0, left: 0, zIndex: 3, background: "var(--x-l2)" }} />
              {Array.from({ length: cols }, (_, c) => (
                <th key={c} style={{ ...cellBase, position: "sticky", top: 0, zIndex: 2, background: "var(--x-l2)", color: "var(--x-text-2)", fontWeight: 500 }}>
                  {colName(c)}
                </th>
              ))}
            </tr>
          </thead>
          <tbody>
            {grid.map((row, r) => (
              <tr key={r}>
                <td style={{ ...cellBase, width: ROW_HEADER_WIDTH, position: "sticky", left: 0, zIndex: 1, background: "var(--x-l2)", color: "var(--x-text-2)", textAlign: "center" }}>
                  {r + 1}
                </td>
                {row.map((cell, c) => {
                  const isFocused = focus?.[0] === r && focus?.[1] === c;
                  const shown = isFocused ? cell : values[r][c];
                  const isError = !isFocused && shown.startsWith("#");
                  return (
                    <td key={c} style={{ ...cellBase, background: isFocused ? "var(--x-l2)" : "var(--x-l0)" }}>
                      <input
                        value={shown}
                        onFocus={() => setFocus([r, c])}
                        onChange={(e) => setCell(r, c, e.target.value)}
                        onKeyDown={(e) => {
                          if (e.key === "Enter" && r + 1 < grid.length) {
                            (e.currentTarget.closest("tbody")?.children[r + 1]?.children[c + 1]?.querySelector("input") as HTMLInputElement | null)?.focus();
                          }
                        }}
                        style={{
                          width: "100%",
                          height: "100%",
                          border: "none",
                          borderRadius: 0,
                          padding: "0 6px",
                          background: "transparent",
                          boxShadow: "none",
                          color: isError ? "var(--x-danger)" : "var(--x-text)",
                          textAlign: !isFocused && shown !== "" && !Number.isNaN(Number(shown)) ? "right" : "left",
                          fontVariantNumeric: "tabular-nums",
                        }}
                      />
                    </td>
                  );
                })}
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </div>
  );
}
