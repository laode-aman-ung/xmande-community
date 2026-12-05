import { useEffect, useState } from "react";
import {
  type LocalWorkerStatus,
  type WorkerHardwareInfo,
  type WorkerJobInfo,
  type WorkstationInfo,
  type WorkstationProbeResult,
  type WorkstationRunResult,
  cancelWorkstationJob,
  deleteWorkstation,
  getLocalWorkerStatus,
  getWorkstationJob,
  listWorkstationJobs,
  listWorkstations,
  probeWorkstation,
  probeWorkstationWorker,
  runOnWorkstation,
  saveWorkstation,
  startLocalWorker,
  stopLocalWorker,
  submitWorkstationJob,
  transferWorkstationFile,
} from "../lib/api";

export default function WorkstationsView() {
  const [items, setItems] = useState<WorkstationInfo[]>([]);
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [formOpen, setFormOpen] = useState(false);

  const [name, setName] = useState("");
  const [host, setHost] = useState("");
  const [port, setPort] = useState("22");
  const [username, setUsername] = useState("");
  const [osType, setOsType] = useState<"auto" | "linux" | "windows">("auto");
  const [identityFile, setIdentityFile] = useState("");
  const [capabilities, setCapabilities] = useState("");
  const [defaultWorkdir, setDefaultWorkdir] = useState("");
  const [workerUrl, setWorkerUrl] = useState("");
  const [workerToken, setWorkerToken] = useState("");

  const [probe, setProbe] = useState<WorkstationProbeResult | null>(null);
  const [workerHardware, setWorkerHardware] = useState<WorkerHardwareInfo | null>(null);
  const [workerJobs, setWorkerJobs] = useState<WorkerJobInfo[]>([]);
  const [selectedJobLog, setSelectedJobLog] = useState<{ id: string; log: string } | null>(null);
  const [command, setCommand] = useState("");
  const [cwd, setCwd] = useState("");
  const [runResult, setRunResult] = useState<WorkstationRunResult | null>(null);

  const [direction, setDirection] = useState<"upload" | "download">("upload");
  const [localPath, setLocalPath] = useState("");
  const [remotePath, setRemotePath] = useState("");
  const [transferResult, setTransferResult] = useState<string | null>(null);

  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [localWorker, setLocalWorker] = useState<LocalWorkerStatus | null>(null);

  async function refresh() {
    try {
      const [list, lw] = await Promise.all([listWorkstations(), getLocalWorkerStatus()]);
      setItems(list);
      setLocalWorker(lw);
      if (list.length > 0 && (!selectedId || !list.some((w) => w.id === selectedId))) {
        setSelectedId(list[0].id);
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    }
  }

  async function toggleLocalWorker() {
    setBusy(true);
    setError(null);
    try {
      const next = localWorker?.active ? await stopLocalWorker() : await startLocalWorker();
      setLocalWorker(next);
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(false);
    }
  }

  useEffect(() => {
    void refresh();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const selected = items.find((w) => w.id === selectedId) ?? null;

  async function handleSave() {
    if (!name.trim() || (!host.trim() && !workerUrl.trim())) return;
    setBusy(true);
    setError(null);
    try {
      const saved = await saveWorkstation({
        name: name.trim(),
        host: host.trim(),
        username: username.trim(),
        port: Number(port) || 22,
        os_type: osType,
        identity_file: identityFile.trim(),
        capabilities: capabilities.trim(),
        default_workdir: defaultWorkdir.trim(),
        worker_url: workerUrl.trim(),
        worker_token: workerToken.trim() || undefined,
      });
      setFormOpen(false);
      setName("");
      setHost("");
      setPort("22");
      setUsername("");
      setIdentityFile("");
      setCapabilities("");
      setDefaultWorkdir("");
      setWorkerUrl("");
      setWorkerToken("");
      await refresh();
      setSelectedId(saved.id);
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(false);
    }
  }

  async function refreshWorker() {
    if (!selected?.worker_configured) return;
    setBusy(true);
    setError(null);
    try {
      const [hw, jobs] = await Promise.all([
        probeWorkstationWorker(selected.id),
        listWorkstationJobs(selected.id),
      ]);
      setWorkerHardware(hw);
      setWorkerJobs(jobs);
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(false);
    }
  }

  async function handleSubmitBackgroundJob() {
    if (!selected || !command.trim()) return;
    setBusy(true);
    setError(null);
    try {
      await submitWorkstationJob(selected.id, command.trim(), cwd.trim() || null);
      setWorkerJobs(await listWorkstationJobs(selected.id));
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(false);
    }
  }

  async function handleInspectJob(jobId: string) {
    if (!selected) return;
    try {
      const detail = await getWorkstationJob(selected.id, jobId);
      setSelectedJobLog({ id: jobId, log: detail.log_tail ?? "(no output yet)" });
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    }
  }

  async function handleCancelJob(jobId: string) {
    if (!selected) return;
    try {
      await cancelWorkstationJob(selected.id, jobId);
      setWorkerJobs(await listWorkstationJobs(selected.id));
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    }
  }

  async function handleDelete(wsId: string) {
    setBusy(true);
    try {
      await deleteWorkstation(wsId);
      setProbe(null);
      setRunResult(null);
      await refresh();
    } finally {
      setBusy(false);
    }
  }

  async function handleProbe() {
    if (!selected) return;
    setBusy(true);
    setError(null);
    try {
      setProbe(await probeWorkstation(selected.id));
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(false);
    }
  }

  async function handleRun() {
    if (!selected || !command.trim()) return;
    setBusy(true);
    setError(null);
    try {
      setRunResult(await runOnWorkstation(selected.id, command.trim(), cwd.trim() || null));
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(false);
    }
  }

  async function handleTransfer() {
    if (!selected || !localPath.trim() || !remotePath.trim()) return;
    setBusy(true);
    setError(null);
    setTransferResult(null);
    try {
      const res = await transferWorkstationFile(selected.id, direction, localPath.trim(), remotePath.trim());
      setTransferResult(
        res.exit_code === 0
          ? `Transfer selesai (${res.duration_s}s)`
          : `Exit ${res.exit_code}: ${res.stderr || res.stdout}`,
      );
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(false);
    }
  }

  return (
    <div style={{ display: "flex", flexDirection: "column", gap: 12, height: "100%" }}>
      {/* Act as Worker (Share This PC via QR) */}
      <div
        style={{
          padding: 12,
          borderRadius: 10,
          background: "var(--x-l1)",
          border: localWorker?.active ? "1px solid var(--x-info)" : "1px solid var(--x-border)",
          display: "flex",
          alignItems: "center",
          justifyContent: "space-between",
          gap: 16,
          flexWrap: "wrap",
        }}
      >
        <div style={{ display: "flex", flexDirection: "column", gap: 4, flex: 1, minWidth: 220 }}>
          <div style={{ display: "flex", alignItems: "center", gap: 10 }}>
            <strong style={{ fontSize: 13 }}>Act as Worker (Share This PC)</strong>
            <label style={{ display: "inline-flex", alignItems: "center", gap: 6, cursor: "pointer", fontSize: 12 }}>
              <input
                type="checkbox"
                checked={Boolean(localWorker?.active)}
                disabled={busy}
                onChange={() => void toggleLocalWorker()}
              />
              <span>{localWorker?.active ? "Online (Ready for Phone)" : "Off"}</span>
            </label>
          </div>
          {localWorker?.hardware && (
            <div style={{ fontSize: 11, color: "var(--x-text-2)" }}>
              {localWorker.hardware.hostname} · {localWorker.hardware.os} · {localWorker.hardware.cpu_cores} cores
              {localWorker.hardware.ram_gb ? ` · ${localWorker.hardware.ram_gb} GB RAM` : ""}
              {localWorker.hardware.gpu ? ` · ${localWorker.hardware.gpu}` : ""}
            </div>
          )}
          {localWorker?.active && localWorker.url && (
            <div style={{ fontSize: 11, color: "var(--x-info)", fontFamily: "monospace" }}>
              {localWorker.url} · Scan QR with XMANDE Mobile
            </div>
          )}
        </div>
        {localWorker?.active && localWorker.qr_svg_data_url && (
          <div style={{ background: "#fff", padding: 6, borderRadius: 8, flexShrink: 0 }}>
            <img
              src={localWorker.qr_svg_data_url}
              alt="Worker Pairing QR"
              style={{ width: 116, height: 116, display: "block" }}
            />
          </div>
        )}
      </div>

      <div style={{ display: "flex", gap: 16, flex: 1, minHeight: 0 }}>
      <div style={{ width: 250, display: "flex", flexDirection: "column", gap: 10, flexShrink: 0 }}>
        <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center" }}>
          <strong>Workstations (SSH)</strong>
          <button onClick={() => setFormOpen((v) => !v)}>{formOpen ? "Cancel" : "+ Add"}</button>
        </div>

        {formOpen && (
          <div
            style={{
              padding: 10,
              borderRadius: 8,
              background: "var(--x-l1)",
              border: "1px solid var(--x-border-strong)",
              display: "flex",
              flexDirection: "column",
              gap: 6,
            }}
          >
            <input placeholder="Name (e.g. Lab GPU)" value={name} onChange={(e) => setName(e.target.value)} />
            <input placeholder="Host / IP (e.g. 192.168.1.50)" value={host} onChange={(e) => setHost(e.target.value)} />
            <div style={{ display: "flex", gap: 6 }}>
              <input
                placeholder="Username"
                value={username}
                onChange={(e) => setUsername(e.target.value)}
                style={{ flex: 1, minWidth: 0 }}
              />
              <input
                placeholder="Port"
                value={port}
                onChange={(e) => setPort(e.target.value)}
                style={{ width: 54 }}
              />
            </div>
            <select value={osType} onChange={(e) => setOsType(e.target.value as "auto" | "linux" | "windows")}>
              <option value="auto">OS: Auto (Linux/macOS)</option>
              <option value="linux">OS: Linux</option>
              <option value="windows">OS: Windows (OpenSSH)</option>
            </select>
            <input
              placeholder="SSH Key path (optional)"
              value={identityFile}
              onChange={(e) => setIdentityFile(e.target.value)}
            />
            <input
              placeholder="Capabilities (e.g. RTX 4090, 64GB)"
              value={capabilities}
              onChange={(e) => setCapabilities(e.target.value)}
            />
            <input
              placeholder="Default remote dir (optional)"
              value={defaultWorkdir}
              onChange={(e) => setDefaultWorkdir(e.target.value)}
            />
            <input
              placeholder="Worker Daemon URL (optional, e.g. http://192.168.1.50:8770)"
              value={workerUrl}
              onChange={(e) => setWorkerUrl(e.target.value)}
            />
            <input
              type="password"
              placeholder="Worker Token (optional)"
              value={workerToken}
              onChange={(e) => setWorkerToken(e.target.value)}
            />
            <button onClick={() => void handleSave()} disabled={busy}>
              Save Workstation
            </button>
          </div>
        )}

        <div style={{ flex: 1, overflow: "auto", display: "flex", flexDirection: "column", gap: 6 }}>
          {items.length === 0 && (
            <p style={{ fontSize: 12, color: "var(--x-muted)" }}>
              No workstations yet. Click <b>+ Add</b> to connect a PC/server via SSH.
            </p>
          )}
          {items.map((ws) => (
            <div
              key={ws.id}
              onClick={() => {
                setSelectedId(ws.id);
                setProbe(null);
                setRunResult(null);
              }}
              style={{
                padding: 10,
                borderRadius: 8,
                cursor: "pointer",
                background: ws.id === selectedId ? "var(--x-l3)" : "var(--x-l1)",
                border: ws.id === selectedId ? "1px solid #4a90e2" : "1px solid var(--x-border-strong)",
              }}
            >
              <div style={{ fontWeight: 600, fontSize: 13 }}>{ws.name}</div>
              <div style={{ fontSize: 11, color: "var(--x-text-2)", fontFamily: "monospace" }}>
                {ws.username}@{ws.host}:{ws.port}
              </div>
              {ws.capabilities && <div style={{ fontSize: 11, color: "var(--x-success)", marginTop: 2 }}>{ws.capabilities}</div>}
            </div>
          ))}
        </div>
      </div>

      <div style={{ flex: 1, minWidth: 0, overflow: "auto", display: "flex", flexDirection: "column", gap: 14 }}>
        {error && <div style={{ color: "var(--x-danger)", fontSize: 13 }}>{error}</div>}
        {!selected ? (
          <div style={{ color: "var(--x-muted)", fontSize: 13 }}>Select or add a Workstation to run heavy tasks.</div>
        ) : (
          <>
            <div
              style={{
                padding: 12,
                borderRadius: 8,
                background: "var(--x-l1)",
                border: "1px solid var(--x-border-strong)",
                display: "flex",
                justifyContent: "space-between",
                alignItems: "center",
                gap: 10,
              }}
            >
              <div>
                <div style={{ fontWeight: 700 }}>{selected.name}</div>
                <div style={{ fontSize: 12, color: "var(--x-text-2)", fontFamily: "monospace" }}>
                  ssh {selected.username}@{selected.host} -p {selected.port} ({selected.os_type})
                </div>
              </div>
              <div style={{ display: "flex", gap: 8 }}>
                <button onClick={() => void handleProbe()} disabled={busy}>
                  Probe Hardware
                </button>
                <button onClick={() => void handleDelete(selected.id)} disabled={busy}>
                  Delete
                </button>
              </div>
            </div>

            {probe && (
              <div
                style={{
                  padding: 10,
                  borderRadius: 8,
                  background: "var(--x-l1)",
                  border: `1px solid ${probe.reachable ? "#3b6e3b" : "#7a2e2e"}`,
                  fontSize: 12,
                }}
              >
                <div style={{ fontWeight: 600, color: probe.reachable ? "var(--x-success)" : "var(--x-danger)", marginBottom: 4 }}>
                  {probe.reachable ? `Connected (${probe.duration_s}s)` : `Unreachable (exit ${probe.exit_code})`}
                </div>
                <pre style={{ margin: 0, whiteSpace: "pre-wrap", fontFamily: "monospace" }}>{probe.summary}</pre>
              </div>
            )}

            <div style={{ padding: 12, borderRadius: 8, background: "var(--x-l1)", border: "1px solid var(--x-border-strong)", display: "flex", flexDirection: "column", gap: 8 }}>
              <strong>Run Heavy Command on Workstation</strong>
              <input
                placeholder="Remote working directory (optional)"
                value={cwd}
                onChange={(e) => setCwd(e.target.value)}
              />
              <div style={{ display: "flex", gap: 8 }}>
                <input
                  placeholder="e.g. nvidia-smi || python train.py"
                  value={command}
                  onChange={(e) => setCommand(e.target.value)}
                  onKeyDown={(e) => {
                    if (e.key === "Enter") void handleRun();
                  }}
                  style={{ flex: 1 }}
                />
                <button onClick={() => void handleRun()} disabled={busy || !command.trim()}>
                  {busy ? "Running..." : "Run via SSH"}
                </button>
                {selected.worker_configured && (
                  <button onClick={() => void handleSubmitBackgroundJob()} disabled={busy || !command.trim()}>
                    Submit Background Job (Daemon)
                  </button>
                )}
              </div>
              {runResult && (
                <div style={{ fontSize: 12, marginTop: 4 }}>
                  <div style={{ color: runResult.exit_code === 0 ? "var(--x-success)" : "var(--x-danger)", marginBottom: 4 }}>
                    Exit: {runResult.exit_code ?? "timeout"} · {runResult.duration_s}s
                  </div>
                  {(runResult.stdout || runResult.stderr) && (
                    <pre
                      style={{
                        margin: 0,
                        padding: 8,
                        borderRadius: 6,
                        background: "var(--x-l0)",
                        maxHeight: 240,
                        overflow: "auto",
                        whiteSpace: "pre-wrap",
                      }}
                    >
                      {[runResult.stdout, runResult.stderr].filter(Boolean).join("\n--- stderr ---\n")}
                    </pre>
                  )}
                </div>
              )}
            </div>

            <div style={{ padding: 12, borderRadius: 8, background: "var(--x-l1)", border: "1px solid var(--x-border-strong)", display: "flex", flexDirection: "column", gap: 8 }}>
              <strong>File Transfer (SCP)</strong>
              <div style={{ display: "flex", gap: 8, alignItems: "center", flexWrap: "wrap" }}>
                <select value={direction} onChange={(e) => setDirection(e.target.value as "upload" | "download")}>
                  <option value="upload">Upload (PC → Workstation)</option>
                  <option value="download">Download (Workstation → PC)</option>
                </select>
                <input
                  placeholder="Local path"
                  value={localPath}
                  onChange={(e) => setLocalPath(e.target.value)}
                  style={{ flex: 1, minWidth: 160 }}
                />
                <input
                  placeholder="Remote path"
                  value={remotePath}
                  onChange={(e) => setRemotePath(e.target.value)}
                  style={{ flex: 1, minWidth: 160 }}
                />
                <button onClick={() => void handleTransfer()} disabled={busy || !localPath.trim() || !remotePath.trim()}>
                  Transfer
                </button>
              </div>
              {transferResult && <div style={{ fontSize: 12, color: "var(--x-success)" }}>{transferResult}</div>}
            </div>

            {selected.worker_configured && (
              <div style={{ padding: 12, borderRadius: 8, background: "var(--x-l1)", border: "1px solid var(--x-border-strong)", display: "flex", flexDirection: "column", gap: 8 }}>
                <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center" }}>
                  <strong>Background Jobs (Worker Daemon: {selected.worker_url})</strong>
                  <button onClick={() => void refreshWorker()} disabled={busy}>
                    Refresh Worker
                  </button>
                </div>
                {workerHardware && (
                  <div style={{ fontSize: 12, color: "var(--x-text-2)" }}>
                    {workerHardware.hostname} · {workerHardware.os} · {workerHardware.cpu_count ?? "?"} CPUs
                    {workerHardware.gpus.length > 0 ? ` · GPU: ${workerHardware.gpus.join(" | ")}` : ""}
                  </div>
                )}
                {workerJobs.length === 0 ? (
                  <div style={{ fontSize: 12, color: "var(--x-muted)" }}>No background jobs yet. Click Refresh Worker or submit a job above.</div>
                ) : (
                  <div style={{ display: "flex", flexDirection: "column", gap: 6 }}>
                    {workerJobs.map((j) => (
                      <div
                        key={j.id}
                        style={{
                          display: "flex",
                          alignItems: "center",
                          gap: 8,
                          padding: 8,
                          borderRadius: 6,
                          background: "var(--x-l0)",
                          fontSize: 12,
                        }}
                      >
                        <span style={{ fontWeight: 600, color: j.status === "completed" ? "var(--x-success)" : j.status === "running" ? "var(--x-info)" : "var(--x-danger)" }}>
                          {j.status}
                        </span>
                        <code style={{ flex: 1, overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>
                          {j.command}
                        </code>
                        <button onClick={() => void handleInspectJob(j.id)}>Log</button>
                        {j.status === "running" && (
                          <button onClick={() => void handleCancelJob(j.id)}>Cancel</button>
                        )}
                      </div>
                    ))}
                  </div>
                )}
                {selectedJobLog && (
                  <pre
                    style={{
                      margin: 0,
                      padding: 8,
                      borderRadius: 6,
                      background: "var(--x-l0)",
                      maxHeight: 200,
                      overflow: "auto",
                      fontSize: 12,
                      whiteSpace: "pre-wrap",
                    }}
                  >
                    {`[${selectedJobLog.id}]\n${selectedJobLog.log}`}
                  </pre>
                )}
              </div>
            )}
          </>
        )}
      </div>
      </div>
    </div>
  );
}
