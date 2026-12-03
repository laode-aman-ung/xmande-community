import { type KeyboardEvent, useEffect, useRef, useState } from "react";
import { execCommand, getAvailableShells } from "../lib/api";

interface Entry {
  command: string;
  cwd: string;
  output: string;
  exitCode: number | null;
  source?: "user" | "assistant";
}

interface Props {
  cwd?: string | null;
}

function detectHostOs(): "win" | "mac" | "linux" {
  const p =
    (typeof window !== "undefined" ? window.xone?.platform : undefined) ||
    (typeof navigator !== "undefined" ? navigator.platform : "");
  const low = p.toLowerCase();
  if (low.startsWith("win")) return "win";
  if (low.includes("mac") || low === "darwin") return "mac";
  return "linux";
}

export default function TerminalView({ cwd }: Props) {
  const hostOs = detectHostOs();
  const [currentCwd, setCurrentCwd] = useState(cwd || "~");
  const [winShell, setWinShell] = useState<"powershell" | "wsl">("powershell");
  const [wslAvailable, setWslAvailable] = useState(false);
  const [command, setCommand] = useState("");
  const [entries, setEntries] = useState<Entry[]>([]);
  const [cmdHistory, setCmdHistory] = useState<string[]>([]);
  const [historyIdx, setHistoryIdx] = useState<number>(-1);
  const [busy, setBusy] = useState(false);

  const scrollRef = useRef<HTMLDivElement>(null);
  const inputRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    if (hostOs !== "win") return;
    let cancelled = false;
    getAvailableShells()
      .then((info) => {
        if (!cancelled) setWslAvailable(Boolean(info.wsl_available));
      })
      .catch(() => {});
    return () => {
      cancelled = true;
    };
  }, [hostOs]);

  useEffect(() => {
    if (cwd && (hostOs !== "win" || winShell === "powershell")) {
      setCurrentCwd(cwd);
    }
  }, [cwd, hostOs, winShell]);

  useEffect(() => {
    if (scrollRef.current) {
      scrollRef.current.scrollTop = scrollRef.current.scrollHeight;
    }
  }, [entries, busy]);

  async function executeCmd(rawCmd: string, overrideCwd?: string | null, source: "user" | "assistant" = "user") {
    const cmd = rawCmd.trim();
    if (!cmd) return;
    const activeDir = overrideCwd || (currentCwd === "~" ? cwd || null : currentCwd);

    if (cmd === "cls" || cmd === "clear") {
      setEntries([]);
      return;
    }

    setBusy(true);
    setCmdHistory((prev) => (prev[prev.length - 1] === cmd ? prev : [...prev, cmd]));
    setHistoryIdx(-1);

    const activeShell = hostOs === "win" ? winShell : null;
    try {
      // Handle `cd <dir>` by resolving the resulting working directory on the host.
      if (/^cd(\s+|$)/i.test(cmd) && !cmd.includes("&&") && !cmd.includes(";")) {
        const target = cmd.slice(2).trim();
        if (!target) {
          setEntries((prev) => [...prev, { command: cmd, cwd: activeDir || "~", output: activeDir || "~", exitCode: 0, source }]);
          return;
        }
        const probeCmd =
          hostOs === "win" && winShell === "powershell"
            ? `Set-Location '${target.replace(/'/g, "''")}'; (Get-Location).Path`
            : `cd "${target}" && pwd`;
        const probe = await execCommand(probeCmd, 10, activeDir, activeShell);
        if (probe.exit_code === 0 && probe.stdout.trim()) {
          const nextDir = probe.stdout.trim().split(/\r?\n/)[0];
          setCurrentCwd(nextDir);
          setEntries((prev) => [...prev, { command: cmd, cwd: activeDir || "~", output: "", exitCode: 0, source }]);
        } else {
          const errOut = (probe.stderr || probe.stdout || "Directory not found").trim();
          setEntries((prev) => [...prev, { command: cmd, cwd: activeDir || "~", output: errOut, exitCode: probe.exit_code, source }]);
        }
        return;
      }

      const result = await execCommand(cmd, 60, activeDir, activeShell);
      const output = result.timed_out
        ? "[command timed out]"
        : `${result.stdout}${result.stderr ? `\n${result.stderr}` : ""}`.trimEnd();
      setEntries((prev) => [
        ...prev,
        { command: cmd, cwd: activeDir || "~", output, exitCode: result.exit_code, source },
      ]);
    } catch (err) {
      setEntries((prev) => [
        ...prev,
        { command: cmd, cwd: activeDir || "~", output: String(err), exitCode: null, source },
      ]);
    } finally {
      setBusy(false);
      setTimeout(() => inputRef.current?.focus(), 0);
    }
  }

  useEffect(() => {
    const onRun = (e: Event) => {
      const detail = (e as CustomEvent<{ command: string; cwd?: string | null }>).detail;
      if (detail?.command) {
        void executeCmd(detail.command, detail.cwd, "assistant");
      }
    };
    const onLog = (e: Event) => {
      const detail = (e as CustomEvent<{ command: string; output: string; exitCode?: number | null; cwd?: string }>).detail;
      if (detail?.command) {
        setEntries((prev) => [
          ...prev,
          {
            command: detail.command,
            cwd: detail.cwd || currentCwd || "~",
            output: detail.output,
            exitCode: detail.exitCode ?? 0,
            source: "assistant",
          },
        ]);
      }
    };
    window.addEventListener("xone-terminal-run", onRun);
    window.addEventListener("xone-terminal-log", onLog);
    return () => {
      window.removeEventListener("xone-terminal-run", onRun);
      window.removeEventListener("xone-terminal-log", onLog);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [currentCwd]);

  function handleKeyDown(e: KeyboardEvent<HTMLInputElement>) {
    if (e.key === "Enter") {
      const cmd = command;
      setCommand("");
      void executeCmd(cmd, null, "user");
    } else if (e.key === "ArrowUp") {
      if (cmdHistory.length === 0) return;
      e.preventDefault();
      const nextIdx = historyIdx === -1 ? cmdHistory.length - 1 : Math.max(0, historyIdx - 1);
      setHistoryIdx(nextIdx);
      setCommand(cmdHistory[nextIdx]);
    } else if (e.key === "ArrowDown") {
      if (historyIdx === -1) return;
      e.preventDefault();
      if (historyIdx >= cmdHistory.length - 1) {
        setHistoryIdx(-1);
        setCommand("");
      } else {
        const nextIdx = historyIdx + 1;
        setHistoryIdx(nextIdx);
        setCommand(cmdHistory[nextIdx]);
      }
    } else if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === "l") {
      e.preventDefault();
      setEntries([]);
    }
  }

  async function toggleWinShell() {
    const next = winShell === "powershell" ? "wsl" : "powershell";
    setWinShell(next);
    if (next === "wsl") {
      try {
        const probe = await execCommand("pwd", 10, currentCwd === "~" ? cwd || null : currentCwd, "wsl");
        if (probe.exit_code === 0 && probe.stdout.trim()) {
          setCurrentCwd(probe.stdout.trim().split(/\r?\n/)[0]);
        }
      } catch {
        // Keep currentCwd if pwd probe fails
      }
    } else if (cwd) {
      setCurrentCwd(cwd);
    }
    setTimeout(() => inputRef.current?.focus(), 0);
  }

  function renderPrompt(dir: string, source?: "user" | "assistant") {
    const tag = source === "assistant" ? <span style={{ color: "var(--x-warn)", marginRight: 6 }}>[assistant]</span> : null;
    if (hostOs === "win" && winShell === "powershell") {
      return (
        <>
          {tag}
          <span style={{ color: "var(--x-success)" }}>PS</span>{" "}
          <span style={{ color: "var(--x-info)" }}>{dir}</span>
          <span style={{ color: "var(--x-text)" }}>&gt;</span>
        </>
      );
    }
    const userLabel = hostOs === "win" ? "wsl" : "xone";
    return (
      <>
        {tag}
        <span style={{ color: "var(--x-success)" }}>{userLabel}</span>
        <span style={{ color: "var(--x-text)" }}>:</span>
        <span style={{ color: "var(--x-info)" }}>{dir}</span>
        <span style={{ color: "var(--x-text)" }}>$</span>
      </>
    );
  }

  return (
    <div
      className="xone-force-dark"
      style={{
        display: "flex",
        flexDirection: "column",
        height: "100%",
        fontFamily: 'Consolas, "Cascadia Mono", "Fira Code", monospace',
        background: "var(--x-l0)",
        color: "var(--x-text)",
        borderRadius: 8,
        border: "1px solid var(--x-border)",
        overflow: "hidden",
      }}
    >
      <div
        style={{
          display: "flex",
          alignItems: "center",
          justifyContent: "space-between",
          padding: "5px 10px",
          background: "var(--x-l1)",
          borderBottom: "1px solid var(--x-border)",
          fontSize: 11,
          color: "var(--x-text-2)",
        }}
      >
        <span>
          {hostOs === "win"
            ? winShell === "wsl"
              ? "WSL (Ubuntu / Bash)"
              : "Windows PowerShell"
            : hostOs === "mac"
              ? "macOS Terminal"
              : "Linux Bash"}{" "}
          — {currentCwd}
        </span>
        <div style={{ display: "flex", gap: 6 }}>
          {hostOs === "win" && wslAvailable && (
            <button
              onClick={() => void toggleWinShell()}
              disabled={busy}
              style={{ padding: "2px 8px", fontSize: 11, background: "var(--x-l2)", color: "var(--x-text)", border: "1px solid var(--x-border-strong)" }}
            >
              {winShell === "powershell" ? "Switch to WSL Ubuntu" : "Switch to PowerShell"}
            </button>
          )}
          <button
            onClick={() => setEntries([])}
            style={{ padding: "2px 8px", fontSize: 11, background: "var(--x-l2)", color: "var(--x-text)", border: "1px solid var(--x-border-strong)" }}
          >
            Clear
          </button>
        </div>
      </div>

      <div
        ref={scrollRef}
        onClick={() => inputRef.current?.focus()}
        style={{
          flex: 1,
          overflow: "auto",
          padding: "10px 12px",
          fontSize: 13,
          lineHeight: 1.45,
          cursor: "text",
        }}
      >
        {entries.length === 0 && (
          <div style={{ color: "var(--x-muted)", marginBottom: 8 }}>
            XMANDE Terminal ready. Type a command (e.g. dir, ls, git status, cd, cls) or ask XMANDE Assistant.
          </div>
        )}
        {entries.map((e, i) => (
          <div key={i} style={{ marginBottom: 8 }}>
            <div>
              {renderPrompt(e.cwd, e.source)}{" "}
              <span style={{ color: "#ffffff" }}>{e.command}</span>
            </div>
            {e.output && (
              <pre style={{ whiteSpace: "pre-wrap", wordBreak: "break-word", margin: "2px 0 0", color: "var(--x-text)" }}>
                {e.output}
              </pre>
            )}
            {e.exitCode !== null && e.exitCode !== 0 && (
              <div style={{ color: "var(--x-danger)", fontSize: 11, marginTop: 2 }}>[exit code {e.exitCode}]</div>
            )}
          </div>
        ))}

        <div style={{ display: "flex", alignItems: "center", gap: 6 }}>
          <span style={{ flexShrink: 0 }}>{renderPrompt(currentCwd)}</span>
          <input
            ref={inputRef}
            value={command}
            onChange={(e) => setCommand(e.target.value)}
            onKeyDown={handleKeyDown}
            disabled={busy}
            autoFocus
            placeholder={busy ? "running..." : ""}
            style={{
              flex: 1,
              minWidth: 0,
              background: "transparent",
              border: "none",
              outline: "none",
              boxShadow: "none",
              color: "#ffffff",
              fontFamily: "inherit",
              fontSize: 13,
              padding: 0,
            }}
          />
        </div>
      </div>
    </div>
  );
}
