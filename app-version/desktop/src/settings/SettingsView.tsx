import { type ReactNode, useEffect, useState } from "react";
import { HOME_CITY_KEY } from "../briefing/BriefingCard";
import { IS_PRO_EDITION } from "../lib/edition";
import {
  AGENT_BASE,
  type ActuatorExperienceItem,
  DEFAULT_LLM_MODEL,
  type McpServerInfo,
  type McpServerInput,
  type MemoryEntryItem,
  type OllamaModelsResponse,
  type PluginInfo,
  SERVER_BASE,
  type UserProfileData,
  agentApiKeyStatus,
  clearActuatorExperience,
  clearAgentApiKey,
  deleteMcpServer,
  deleteMemoryEntry,
  fetchOllamaModels,
  pullOllamaModel,
  fetchProviderUrl,
  getGlobalInstructions,
  getUserProfile,
  installPluginFromFolder,
  listActuatorExperience,
  listMcpServers,
  listMemories,
  listPlugins,
  loadLlmConfig,
  reconnectMcpServer,
  saveAgentApiKey,
  saveGlobalInstructions,
  saveLlmConfig,
  saveMcpServer,
  saveMemoryEntry,
  saveProviderUrl,
  syncUserProfileFromTelegram,
  toggleMcpServer,
  togglePlugin,
  uninstallPlugin,
  updateUserProfile,
} from "../lib/api";
import { getUserItem, setUserItem } from "../lib/userStorage";
import WelcomeSettingsSection from "../welcome/WelcomeSettingsSection";
import AccountProfileSection, { AccountAuthSection } from "./AccountProfileSection";

interface ProviderCatalogEntry {
  id: string;
  label: string;
  defaultModel: string;
  placeholder: string;
  requiresApiKey: boolean;
  supportsBaseUrl?: boolean;
  defaultBaseUrl?: string;
}

const PROVIDER_CATALOG: readonly ProviderCatalogEntry[] = [
  ...(IS_PRO_EDITION
    ? [
        {
          id: "xone_pro",
          label: "XMANDE Pro (Managed AI)",
          defaultModel: "xone-pro-default",
          placeholder: "",
          requiresApiKey: false,
        } satisfies ProviderCatalogEntry,
      ]
    : []),
  { id: "anthropic", label: "Anthropic (Cloud)", defaultModel: "claude-sonnet-4-6", placeholder: "sk-ant-...", requiresApiKey: true },
  { id: "openai", label: "OpenAI (Cloud)", defaultModel: "gpt-4.1", placeholder: "sk-...", requiresApiKey: true },
  { id: "gemini", label: "Gemini (Cloud)", defaultModel: "gemini-2.0-flash", placeholder: "AIza...", requiresApiKey: true },
  { id: "openrouter", label: "OpenRouter (Cloud)", defaultModel: "anthropic/claude-sonnet-4", placeholder: "sk-or-...", requiresApiKey: true },
  { id: "groq", label: "Groq (Cloud)", defaultModel: "llama-3.3-70b-versatile", placeholder: "gsk_...", requiresApiKey: true },
  { id: "xai", label: "xAI / Grok (Cloud)", defaultModel: "grok-3", placeholder: "xai-...", requiresApiKey: true },
  { id: "deepseek", label: "DeepSeek (Cloud)", defaultModel: "deepseek-chat", placeholder: "sk-...", requiresApiKey: true },
  { id: "mistral", label: "Mistral (Cloud)", defaultModel: "mistral-large-latest", placeholder: "API key...", requiresApiKey: true },
  { id: "together", label: "Together AI (Cloud)", defaultModel: "meta-llama/Llama-3.3-70B-Instruct-Turbo", placeholder: "API key...", requiresApiKey: true },
  { id: "fireworks", label: "Fireworks AI (Cloud)", defaultModel: "accounts/fireworks/models/llama-v3p3-70b-instruct", placeholder: "fw_...", requiresApiKey: true },
  { id: "cerebras", label: "Cerebras (Cloud)", defaultModel: "llama-3.3-70b", placeholder: "csk-...", requiresApiKey: true },
  { id: "deepinfra", label: "DeepInfra (Cloud)", defaultModel: "meta-llama/Llama-3.3-70B-Instruct", placeholder: "API key...", requiresApiKey: true },
  { id: "perplexity", label: "Perplexity (Cloud)", defaultModel: "sonar-pro", placeholder: "pplx-...", requiresApiKey: true },
  { id: "moonshot", label: "Moonshot AI / Kimi (Cloud)", defaultModel: "moonshot-v1-8k", placeholder: "sk-...", requiresApiKey: true },
  { id: "zhipu", label: "Zhipu AI / GLM (Cloud)", defaultModel: "glm-4-plus", placeholder: "API key...", requiresApiKey: true },
  {
    id: "lmstudio",
    label: "LM Studio (Local)",
    defaultModel: "local-model",
    placeholder: "Optional API key",
    requiresApiKey: false,
    supportsBaseUrl: true,
    defaultBaseUrl: "http://127.0.0.1:1234/v1",
  },
  {
    id: "custom",
    label: "Custom OpenAI-Compatible",
    defaultModel: "default",
    placeholder: "Optional API key",
    requiresApiKey: false,
    supportsBaseUrl: true,
    defaultBaseUrl: "http://127.0.0.1:8000/v1",
  },
];

interface QuickField {
  key: string;
  label: string;
  placeholder?: string;
  secret?: boolean;
  browse?: "directory" | "file";
  /** Opens in the user's real browser (window.xone.openExternal) — e.g. where to create a token. */
  helpUrl?: string;
  helpLabel?: string;
}

interface QuickConnector {
  id: string;
  icon: string;
  label: string;
  description: string;
  /** Shown under the description for presets that need upfront setup help (e.g. installing a
   * CLI) rather than a value to type in — unlike QuickField.helpUrl, which sits next to one
   * specific field. */
  helpUrl?: string;
  helpLabel?: string;
  fields: QuickField[];
  build: (values: Record<string, string>) => McpServerInput;
}

// Curated one-click connectors: each asks only for the 1-2 values that
// actually differ per user, instead of the raw stdio/HTTP form below. That
// raw form (command, args, env, headers) still exists under "Advanced" for
// anyone wiring up a server these cards don't cover.
const QUICK_CONNECTORS: QuickConnector[] = [
  {
    id: "filesystem",
    icon: "📁",
    label: "Filesystem",
    description: "Let the Assistant read and write files in a folder you choose.",
    fields: [{ key: "path", label: "Folder", placeholder: "C:\\Users\\you\\Documents", browse: "directory" }],
    build: (v) => ({
      name: "Filesystem",
      transport: "stdio",
      command: "npx",
      args: ["-y", "@modelcontextprotocol/server-filesystem", v.path?.trim() || "C:\\Users"],
      enabled: true,
      connect: true,
    }),
  },
  {
    id: "fetch",
    icon: "🌐",
    label: "Fetch (Web)",
    description: "Let the Assistant fetch and read public web pages.",
    fields: [],
    build: () => ({
      name: "Fetch",
      transport: "stdio",
      command: "uvx",
      args: ["mcp-server-fetch"],
      enabled: true,
      connect: true,
    }),
  },
  {
    id: "github",
    icon: "🐙",
    label: "GitHub",
    description: "Let the Assistant read issues, PRs and code in your GitHub repos.",
    fields: [
      {
        key: "token",
        label: "Personal access token",
        placeholder: "ghp_...",
        secret: true,
        helpUrl: "https://github.com/settings/tokens/new?description=XMANDE&scopes=repo",
        helpLabel: "Create a token on GitHub (repo scope) →",
      },
    ],
    build: (v) => {
      const token = v.token?.trim();
      const env: Record<string, string> = token ? { GITHUB_PERSONAL_ACCESS_TOKEN: token } : {};
      return {
        name: "GitHub",
        transport: "stdio",
        command: "npx",
        args: ["-y", "@modelcontextprotocol/server-github"],
        env,
        enabled: true,
        connect: true,
      };
    },
  },
  {
    id: "sqlite",
    icon: "🗄",
    label: "SQLite",
    description: "Let the Assistant query a local SQLite database file.",
    fields: [{ key: "path", label: "Database file", placeholder: "C:\\path\\to\\db.sqlite", browse: "file" }],
    build: (v) => ({
      name: "SQLite",
      transport: "stdio",
      command: "uvx",
      args: ["mcp-server-sqlite", "--db-path", v.path?.trim() || ""],
      enabled: true,
      connect: true,
    }),
  },
  {
    id: "remote-mcp",
    icon: "☁️",
    label: "Remote server",
    description: "Connect to any remote MCP server by URL (e.g. a company integration).",
    fields: [
      { key: "name", label: "Name", placeholder: "e.g. My Company MCP" },
      { key: "url", label: "Server URL", placeholder: "https://mcp.example.com/mcp" },
      { key: "token", label: "API key (optional)", placeholder: "Bearer token", secret: true },
    ],
    build: (v) => {
      const token = v.token?.trim();
      const headers: Record<string, string> = token ? { Authorization: `Bearer ${token}` } : {};
      return {
        name: v.name?.trim() || "Remote MCP",
        transport: "http",
        url: v.url?.trim() || "",
        headers,
        enabled: true,
        connect: true,
      };
    },
  },
  {
    id: "rclone",
    icon: "🪣",
    label: "Cloud storage (rclone)",
    description:
      "Let the Assistant browse files in Google Drive, S3, Dropbox and other services via your own rclone setup. Needs rclone (1.76+) installed and at least one remote already configured.",
    helpUrl: "https://rclone.org/install/",
    helpLabel: "Install rclone & set up a remote →",
    fields: [],
    build: () => ({
      name: "rclone",
      transport: "stdio",
      command: "npx",
      args: ["-y", "rclone-mcp"],
      env: { RCLONE_READ_ONLY: "1" },
      enabled: true,
      connect: true,
    }),
  },
];

function parseKeyValueLines(raw: string, sep: "=" | ":"): Record<string, string> {
  const out: Record<string, string> = {};
  for (const line of raw.split(/\r?\n/)) {
    const trimmed = line.trim();
    if (!trimmed || trimmed.startsWith("#")) continue;
    const idx = trimmed.indexOf(sep);
    if (idx <= 0) continue;
    const k = trimmed.slice(0, idx).trim();
    const v = trimmed.slice(idx + 1).trim();
    if (k && v) out[k] = v;
  }
  return out;
}

function parseArgs(raw: string): string[] {
  const trimmed = raw.trim();
  if (!trimmed) return [];
  if (trimmed.startsWith("[")) {
    try {
      const parsed = JSON.parse(trimmed);
      if (Array.isArray(parsed)) return parsed.map(String);
    } catch {
      // fall through to shell-style split
    }
  }
  const matches = trimmed.match(/(?:[^\s"]+|"[^"]*")+/g) ?? [];
  return matches.map((m) => m.replace(/^"|"$/g, ""));
}

function PluginsSection() {
  const [plugins, setPlugins] = useState<PluginInfo[]>([]);
  const [loading, setLoading] = useState(true);
  const [busyId, setBusyId] = useState<string | null>(null);
  const [installPath, setInstallPath] = useState("");
  const [installing, setInstalling] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function refresh() {
    setLoading(true);
    try {
      setPlugins(await listPlugins());
      setError(null);
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setLoading(false);
    }
  }

  useEffect(() => {
    void refresh();
  }, []);

  async function handleInstall() {
    const trimmed = installPath.trim();
    if (!trimmed) return;
    setInstalling(true);
    setError(null);
    try {
      await installPluginFromFolder(trimmed);
      setInstallPath("");
      await refresh();
      window.dispatchEvent(new CustomEvent("xone:plugins-changed"));
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setInstalling(false);
    }
  }

  async function handleToggle(plugin: PluginInfo) {
    setBusyId(plugin.id);
    setError(null);
    try {
      await togglePlugin(plugin.id, !plugin.enabled);
      await refresh();
      window.dispatchEvent(new CustomEvent("xone:plugins-changed"));
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setBusyId(null);
    }
  }

  async function handleUninstall(pluginId: string) {
    setBusyId(pluginId);
    setError(null);
    try {
      await uninstallPlugin(pluginId);
      await refresh();
      window.dispatchEvent(new CustomEvent("xone:plugins-changed"));
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setBusyId(null);
    }
  }

  return (
    <div style={{ display: "flex", flexDirection: "column", gap: 10 }}>
      <div style={{ display: "flex", gap: 8, alignItems: "center" }}>
        <input
          style={{ flex: 1 }}
          placeholder="Local plugin folder path (containing xone-plugin.json)"
          value={installPath}
          onChange={(e) => setInstallPath(e.target.value)}
        />
        <button
          type="button"
          className="btn-primary"
          disabled={installing || !installPath.trim()}
          onClick={() => void handleInstall()}
        >
          {installing ? "Installing..." : "Install Plugin"}
        </button>
      </div>

      <details
        style={{
          fontSize: 12,
          color: "var(--x-text-2)",
          padding: "8px 10px",
          borderRadius: 8,
          border: "1px solid var(--x-border)",
          background: "var(--x-surface-2, transparent)",
        }}
      >
        <summary style={{ cursor: "pointer", fontWeight: 500, color: "var(--x-text)" }}>
          Plugin Guide: How to build a compatible XMANDE plugin
        </summary>
        <div style={{ marginTop: 8, display: "flex", flexDirection: "column", gap: 6, lineHeight: 1.45 }}>
          <div>
            Place a <code>xone-plugin.json</code> manifest in a folder (or use{" "}
            <code>examples/sample-plugin/</code> as a starter template; full spec in{" "}
            <code>docs/plugins.md</code>).
          </div>
          <pre
            style={{
              margin: 0,
              padding: "8px 10px",
              borderRadius: 6,
              background: "var(--x-l0)",
              border: "1px solid var(--x-border)",
              fontSize: 11,
              overflowX: "auto",
            }}
          >{`{
  "id": "my-plugin",
  "name": "My Plugin",
  "version": "1.0.0",
  "skills": ["skills/guide.md"],
  "commands_dir": "commands",
  "mcp_servers": { "srv": { "command": "npx", "args": ["-y", "..."] } },
  "ui_panel": { "title": "My UI", "icon": "🧩", "entry": "ui/index.html" }
}`}</pre>
          <div style={{ color: "var(--x-text-3)" }}>
            Workspace plugins also auto-load from <code>&lt;workspace&gt;/.xone/plugins/&lt;id&gt;/</code>.
          </div>
        </div>
      </details>

      {error && (
        <div style={{ fontSize: 12, color: "var(--x-danger, #dc2626)" }}>{error}</div>
      )}

      {loading ? (
        <div style={{ fontSize: 13, color: "var(--x-text-3)" }}>Loading plugins...</div>
      ) : plugins.length === 0 ? (
        <div style={{ fontSize: 13, color: "var(--x-text-3)" }}>
          No plugins installed. Install a folder with <code>xone-plugin.json</code> above.
        </div>
      ) : (
        <div style={{ display: "flex", flexDirection: "column", gap: 8 }}>
          {plugins.map((p) => {
            const mcpCount = Object.keys(p.mcp_servers || {}).length;
            const busy = busyId === p.id;
            return (
              <div
                key={`${p.scope}:${p.id}`}
                style={{
                  display: "flex",
                  justifyContent: "space-between",
                  alignItems: "center",
                  gap: 12,
                  padding: "10px 12px",
                  borderRadius: 8,
                  border: "1px solid var(--x-border)",
                  background: "var(--x-surface-2, transparent)",
                }}
              >
                <div style={{ minWidth: 0, flex: 1 }}>
                  <div style={{ display: "flex", alignItems: "center", gap: 8, flexWrap: "wrap" }}>
                    <strong style={{ fontSize: 13 }}>{p.name}</strong>
                    <span style={{ fontSize: 11, color: "var(--x-text-3)" }}>v{p.version}</span>
                    <span
                      style={{
                        fontSize: 11,
                        padding: "1px 6px",
                        borderRadius: 999,
                        border: "1px solid var(--x-border)",
                        color: "var(--x-text-2)",
                      }}
                    >
                      {p.scope}
                    </span>
                  </div>
                  {p.description && (
                    <div style={{ fontSize: 12, color: "var(--x-text-2)", marginTop: 2 }}>
                      {p.description}
                    </div>
                  )}
                  <div style={{ fontSize: 11, color: "var(--x-text-3)", marginTop: 4 }}>
                    Skills: {p.skills.length} · Commands: {p.commands_dir ? "yes" : "no"} · MCP: {mcpCount} · UI: {p.ui_panel ? "yes" : "no"}
                  </div>
                </div>
                <div style={{ display: "flex", gap: 6, flexShrink: 0 }}>
                  <button
                    type="button"
                    className={p.enabled ? "btn-secondary" : "btn-primary"}
                    disabled={busy}
                    onClick={() => void handleToggle(p)}
                  >
                    {p.enabled ? "Disable" : "Enable"}
                  </button>
                  {p.scope === "global" && (
                    <button
                      type="button"
                      className="btn-secondary"
                      disabled={busy}
                      onClick={() => void handleUninstall(p.id)}
                    >
                      Uninstall
                    </button>
                  )}
                </div>
              </div>
            );
          })}
        </div>
      )}
    </div>
  );
}

function McpConnectorsSection() {
  const [servers, setServers] = useState<McpServerInfo[]>([]);
  const [loading, setLoading] = useState(true);
  const [busyId, setBusyId] = useState<string | null>(null);
  const [adding, setAdding] = useState(false);
  const [advancedOpen, setAdvancedOpen] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const [name, setName] = useState("");
  const [transport, setTransport] = useState<"stdio" | "http">("stdio");
  const [command, setCommand] = useState("npx");
  const [argsText, setArgsText] = useState("");
  const [envText, setEnvText] = useState("");
  const [url, setUrl] = useState("");
  const [headersText, setHeadersText] = useState("");

  const [quickOpenId, setQuickOpenId] = useState<string | null>(null);
  const [quickValues, setQuickValues] = useState<Record<string, string>>({});
  const [quickBusyId, setQuickBusyId] = useState<string | null>(null);
  const [quickError, setQuickError] = useState<string | null>(null);

  async function refresh() {
    setLoading(true);
    try {
      setServers(await listMcpServers());
      setError(null);
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setLoading(false);
    }
  }

  useEffect(() => {
    void refresh();
  }, []);

  function openQuick(id: string) {
    setQuickOpenId((cur) => (cur === id ? null : id));
    setQuickValues({});
    setQuickError(null);
  }

  async function handleQuickConnect(preset: QuickConnector) {
    setQuickBusyId(preset.id);
    setQuickError(null);
    try {
      // The server always answers 200 here — a failed connection attempt comes back as
      // status "error" in the body, not an HTTP error, so a thrown exception alone would
      // miss it and this card would look like it succeeded.
      const result = await saveMcpServer(preset.build(quickValues));
      if (result.status === "error") {
        setQuickError(result.error || "Could not connect.");
        await refresh();
        return;
      }
      setQuickOpenId(null);
      setQuickValues({});
      await refresh();
    } catch (err) {
      setQuickError(err instanceof Error ? err.message : String(err));
    } finally {
      setQuickBusyId(null);
    }
  }

  async function handleAdd() {
    if (!name.trim()) return;
    setAdding(true);
    setError(null);
    try {
      // Same as handleQuickConnect: a failed connection attempt comes back as status
      // "error" in a 200 response, not a thrown exception.
      const result = await saveMcpServer({
        name: name.trim(),
        transport,
        command: transport === "stdio" ? command.trim() : "",
        args: transport === "stdio" ? parseArgs(argsText) : [],
        env: transport === "stdio" ? parseKeyValueLines(envText, "=") : {},
        url: transport === "http" ? url.trim() : "",
        headers: transport === "http" ? parseKeyValueLines(headersText, ":") : {},
        enabled: true,
        connect: true,
      });
      if (result.status === "error") {
        setError(result.error || "Could not connect.");
        await refresh();
        return;
      }
      setName("");
      setArgsText("");
      setEnvText("");
      setUrl("");
      setHeadersText("");
      setAdvancedOpen(false);
      await refresh();
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setAdding(false);
    }
  }

  async function handleToggle(s: McpServerInfo) {
    setBusyId(s.id);
    try {
      await toggleMcpServer(s.id, !s.enabled);
      await refresh();
    } finally {
      setBusyId(null);
    }
  }

  async function handleReconnect(id: string) {
    setBusyId(id);
    try {
      await reconnectMcpServer(id);
      await refresh();
    } finally {
      setBusyId(null);
    }
  }

  async function handleDelete(id: string) {
    setBusyId(id);
    try {
      await deleteMcpServer(id);
      await refresh();
    } finally {
      setBusyId(null);
    }
  }

  const serverById = new Map(servers.map((s) => [s.id, s]));

  return (
    <section>
      <p style={{ margin: "0 0 10px", fontSize: 12, color: "var(--x-text-2)" }}>
        Connect tools and data the Assistant can use. Pick one below, or add a custom server under Advanced.
      </p>

      {quickError && <p style={{ color: "var(--x-danger)", fontSize: 12, margin: "0 0 8px" }}>{quickError}</p>}

      <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fill, minmax(250px, 1fr))", gap: 10, marginBottom: 14 }}>
        {QUICK_CONNECTORS.map((preset) => {
          const existing = serverById.get(preset.id);
          const open = quickOpenId === preset.id;
          const busy = quickBusyId === preset.id;
          const statusLabel = !existing
            ? null
            : existing.status === "connected"
              ? "Connected"
              : existing.status === "error"
                ? "Error"
                : existing.enabled
                  ? "Added"
                  : "Disabled";
          const statusColor =
            existing?.status === "connected" ? "#6a6" : existing?.status === "error" ? "#f66" : "var(--x-muted)";
          return (
            <div
              key={preset.id}
              style={{
                padding: 12,
                borderRadius: 8,
                border: "1px solid var(--x-border-strong)",
                background: "var(--x-l1)",
                display: "flex",
                flexDirection: "column",
                gap: 8,
              }}
            >
              <div style={{ display: "flex", alignItems: "flex-start", gap: 8 }}>
                <span style={{ fontSize: 18, lineHeight: 1 }}>{preset.icon}</span>
                <div style={{ flex: 1 }}>
                  <div style={{ fontWeight: 600, fontSize: 13 }}>{preset.label}</div>
                  <div style={{ fontSize: 11, color: "var(--x-text-2)" }}>{preset.description}</div>
                  {!existing && preset.helpUrl && (
                    <button
                      type="button"
                      onClick={() => void window.xone.openExternal(preset.helpUrl!)}
                      style={{
                        background: "transparent",
                        border: "none",
                        color: "var(--x-info)",
                        fontSize: 11,
                        padding: 0,
                        marginTop: 2,
                        textAlign: "left",
                        cursor: "pointer",
                      }}
                    >
                      {preset.helpLabel ?? "Learn more →"}
                    </button>
                  )}
                </div>
                {existing ? (
                  <span style={{ fontSize: 11, color: statusColor, whiteSpace: "nowrap" }}>{statusLabel}</span>
                ) : (
                  <button
                    type="button"
                    onClick={() => (preset.fields.length === 0 ? void handleQuickConnect(preset) : openQuick(preset.id))}
                    disabled={busy}
                    style={{ fontSize: 11, whiteSpace: "nowrap" }}
                  >
                    {busy ? "Connecting…" : open ? "Cancel" : "Connect"}
                  </button>
                )}
              </div>

              {existing && (
                <div style={{ fontSize: 11, color: "var(--x-muted)" }}>Manage it in the list below.</div>
              )}

              {open && !existing && (
                <div style={{ display: "flex", flexDirection: "column", gap: 6 }}>
                  {preset.fields.map((f) => (
                    <div key={f.key} style={{ display: "flex", flexDirection: "column", gap: 4 }}>
                      <label style={{ fontSize: 11, color: "var(--x-text-2)" }}>{f.label}</label>
                      <div style={{ display: "flex", gap: 6 }}>
                        <input
                          type={f.secret ? "password" : "text"}
                          placeholder={f.placeholder}
                          value={quickValues[f.key] ?? ""}
                          onChange={(e) => setQuickValues((v) => ({ ...v, [f.key]: e.target.value }))}
                          style={{ flex: 1 }}
                        />
                        {f.browse && (
                          <button
                            type="button"
                            onClick={async () => {
                              const picked =
                                f.browse === "directory" ? await window.xone.selectDirectory() : await window.xone.selectFile();
                              if (picked) setQuickValues((v) => ({ ...v, [f.key]: picked }));
                            }}
                            style={{ fontSize: 11, whiteSpace: "nowrap" }}
                          >
                            Browse…
                          </button>
                        )}
                      </div>
                      {f.helpUrl && (
                        <button
                          type="button"
                          onClick={() => void window.xone.openExternal(f.helpUrl!)}
                          style={{
                            background: "transparent",
                            border: "none",
                            color: "var(--x-info)",
                            fontSize: 11,
                            padding: 0,
                            textAlign: "left",
                            cursor: "pointer",
                          }}
                        >
                          {f.helpLabel ?? "Get one →"}
                        </button>
                      )}
                    </div>
                  ))}
                  <div style={{ display: "flex", justifyContent: "flex-end" }}>
                    <button type="button" onClick={() => void handleQuickConnect(preset)} disabled={busy} style={{ fontSize: 12 }}>
                      {busy ? "Connecting…" : "Connect"}
                    </button>
                  </div>
                </div>
              )}
            </div>
          );
        })}
      </div>

      <div style={{ marginBottom: 12 }}>
        <button type="button" onClick={() => setAdvancedOpen((v) => !v)} style={{ fontSize: 12 }}>
          {advancedOpen ? "Cancel" : "+ Advanced: custom server"}
        </button>
      </div>

      {error && <p style={{ color: "var(--x-danger)", fontSize: 12, margin: "0 0 8px" }}>{error}</p>}

      {advancedOpen && (
        <div
          style={{
            padding: 12,
            marginBottom: 12,
            borderRadius: 8,
            border: "1px solid var(--x-border-strong)",
            background: "var(--x-l1)",
            display: "flex",
            flexDirection: "column",
            gap: 8,
            fontSize: 13,
          }}
        >
          <p style={{ margin: 0, fontSize: 11, color: "var(--x-text-2)" }}>
            For a server not listed above: any Model Context Protocol server, local or remote.
          </p>

          <div style={{ display: "flex", gap: 8, flexWrap: "wrap" }}>
            <input
              placeholder="Name (e.g. GitHub, Notion)"
              value={name}
              onChange={(e) => setName(e.target.value)}
              style={{ flex: 1, minWidth: 180 }}
            />
            <select value={transport} onChange={(e) => setTransport(e.target.value as "stdio" | "http")}>
              <option value="stdio">Local (stdio)</option>
              <option value="http">Remote (HTTP / SSE)</option>
            </select>
          </div>

          {transport === "stdio" ? (
            <>
              <div style={{ display: "flex", gap: 8 }}>
                <input
                  placeholder="Command (e.g. npx, uvx, python)"
                  value={command}
                  onChange={(e) => setCommand(e.target.value)}
                  style={{ width: 140 }}
                />
                <input
                  placeholder="Args (e.g. -y @modelcontextprotocol/server-github)"
                  value={argsText}
                  onChange={(e) => setArgsText(e.target.value)}
                  style={{ flex: 1 }}
                />
              </div>
              <textarea
                rows={2}
                placeholder="Optional env vars (one KEY=VALUE per line)"
                value={envText}
                onChange={(e) => setEnvText(e.target.value)}
                style={{ width: "100%", boxSizing: "border-box", fontFamily: "monospace", fontSize: 12 }}
              />
            </>
          ) : (
            <>
              <input
                placeholder="Server URL (e.g. https://mcp.example.com/mcp)"
                value={url}
                onChange={(e) => setUrl(e.target.value)}
                style={{ width: "100%", boxSizing: "border-box" }}
              />
              <textarea
                rows={2}
                placeholder="Optional headers (one Header: Value per line, e.g. Authorization: Bearer ...)"
                value={headersText}
                onChange={(e) => setHeadersText(e.target.value)}
                style={{ width: "100%", boxSizing: "border-box", fontFamily: "monospace", fontSize: 12 }}
              />
            </>
          )}

          <div style={{ display: "flex", justifyContent: "flex-end", gap: 8 }}>
            <button onClick={() => setAdvancedOpen(false)} disabled={adding}>
              Cancel
            </button>
            <button
              onClick={() => void handleAdd()}
              disabled={adding || !name.trim() || (transport === "stdio" ? !command.trim() : !url.trim())}
            >
              {adding ? "Connecting…" : "Save & Connect"}
            </button>
          </div>
        </div>
      )}

      {loading ? (
        <div style={{ fontSize: 12, color: "var(--x-muted)" }}>Loading connectors…</div>
      ) : servers.length === 0 ? (
        <div style={{ fontSize: 12, color: "var(--x-muted)", padding: "8px 0" }}>
          Nothing connected yet. Pick a connector above to get started.
        </div>
      ) : (
        <div style={{ display: "flex", flexDirection: "column", gap: 10 }}>
          {servers.map((s) => {
            const busy = busyId === s.id;
            const statusColor =
              s.status === "connected" ? "#6a6" : s.status === "error" ? "#f66" : "#999";
            return (
              <div
                key={s.id}
                style={{
                  padding: 12,
                  borderRadius: 8,
                  border: "1px solid var(--x-border-strong)",
                  background: "var(--x-l1)",
                  display: "flex",
                  flexDirection: "column",
                  gap: 6,
                }}
              >
                <div style={{ display: "flex", alignItems: "center", gap: 8, flexWrap: "wrap" }}>
                  <b>{s.name}</b>
                  <span style={{ fontSize: 11, color: "var(--x-muted)" }}>({s.transport})</span>
                  <span style={{ fontSize: 12, color: statusColor }}>
                    — {s.status === "connected" ? `connected (${s.tools.length} tool${s.tools.length === 1 ? "" : "s"})` : s.status}
                  </span>
                  <span style={{ flex: 1 }} />
                  <button onClick={() => void handleToggle(s)} disabled={busy} style={{ fontSize: 11 }}>
                    {s.enabled ? "Disable" : "Enable"}
                  </button>
                  {s.enabled && (
                    <button onClick={() => void handleReconnect(s.id)} disabled={busy} style={{ fontSize: 11 }}>
                      {busy ? "…" : "Reconnect"}
                    </button>
                  )}
                  <button onClick={() => void handleDelete(s.id)} disabled={busy} style={{ fontSize: 11, color: "var(--x-danger)" }}>
                    Remove
                  </button>
                </div>
                <div style={{ fontSize: 12, color: "var(--x-muted)", fontFamily: "monospace", wordBreak: "break-all" }}>
                  {s.transport === "http" ? s.url : `${s.command} ${s.args.join(" ")}`.trim()}
                </div>
                {s.error && <div style={{ fontSize: 12, color: "var(--x-danger)" }}>{s.error}</div>}
                {s.tools.length > 0 && (
                  <div style={{ fontSize: 11, color: "var(--x-text-2)" }}>
                    Tools: {s.tools.map((t) => t.name).join(", ")}
                  </div>
                )}
              </div>
            );
          })}
        </div>
      )}
    </section>
  );
}

function ExperienceMemorySection() {
  const [items, setItems] = useState<ActuatorExperienceItem[]>([]);
  const [loading, setLoading] = useState(true);

  async function refresh() {
    setLoading(true);
    try {
      setItems(await listActuatorExperience());
    } catch {
      setItems([]);
    } finally {
      setLoading(false);
    }
  }

  useEffect(() => {
    void refresh();
  }, []);

  async function forget(category?: string, targetId?: string) {
    await clearActuatorExperience(category, targetId);
    await refresh();
  }

  return (
    <section>
      <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", marginBottom: 8 }}>
        <div style={{ fontSize: 12, color: "var(--x-text-2)" }}>
          XMANDE remembers previously successful actuators and prioritizes them first.
        </div>
        <div style={{ display: "flex", gap: 8 }}>
          <button onClick={() => void refresh()}>Refresh</button>
          {items.length > 0 && <button onClick={() => void forget()}>Clear All</button>}
        </div>
      </div>
      {loading ? (
        <div style={{ fontSize: 12, color: "var(--x-muted)" }}>Loading…</div>
      ) : items.length === 0 ? (
        <div style={{ fontSize: 12, color: "var(--x-muted)" }}>No actuator experience history yet.</div>
      ) : (
        <div style={{ display: "flex", flexDirection: "column", gap: 6 }}>
          {items.map((item) => (
            <div
              key={`${item.category}:${item.target_id}`}
              style={{
                display: "flex",
                alignItems: "center",
                gap: 8,
                padding: 8,
                borderRadius: 6,
                background: "var(--x-l1)",
                border: "1px solid var(--x-border-strong)",
                fontSize: 12,
              }}
            >
              <span style={{ fontWeight: 700, color: "var(--x-info)", minWidth: 84 }}>{item.category}</span>
              <span style={{ flex: 1 }}>
                <strong>{item.label || item.target_id}</strong>{" "}
                <span style={{ color: "var(--x-muted)" }}>
                  (ok: {item.success_count}, fail: {item.fail_count})
                </span>
              </span>
              <button onClick={() => void forget(item.category, item.target_id)}>Forget</button>
            </div>
          ))}
        </div>
      )}
    </section>
  );
}

function UserProfileSection() {
  const [profile, setProfile] = useState<UserProfileData | null>(null);
  const [fields, setFields] = useState<{ key: string; value: string }[]>([]);
  const [prefsText, setPrefsText] = useState("");
  const [saving, setSaving] = useState(false);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [status, setStatus] = useState<{ text: string; isError?: boolean } | null>(null);

  useEffect(() => {
    getUserProfile()
      .then((p) => {
        setProfile(p);
        setPrefsText((p.preferences ?? []).join(", "));
        setFields(Object.entries(p.fields ?? {}).map(([key, value]) => ({ key, value })));
      })
      .catch((err) => setLoadError(err instanceof Error ? err.message : "Failed to load profile"));
  }, []);

  async function save() {
    if (!profile) return;
    setSaving(true);
    setStatus(null);
    try {
      const saved = await updateUserProfile({
        ...profile,
        preferences: prefsText
          .split(",")
          .map((s) => s.trim())
          .filter(Boolean),
        fields: Object.fromEntries(fields.filter((f) => f.key.trim()).map((f) => [f.key.trim(), f.value.trim()])),
      });
      setProfile(saved);
      if (saved.display_name) {
        window.dispatchEvent(new CustomEvent("xone-profile-updated", { detail: { displayName: saved.display_name } }));
      }
      setStatus({ text: "User profile saved." });
      setTimeout(() => setStatus(null), 2500);
    } catch (err) {
      setStatus({ text: err instanceof Error ? err.message : "Failed to save profile", isError: true });
    } finally {
      setSaving(false);
    }
  }

  async function handleSyncTelegram() {
    setSaving(true);
    setStatus(null);
    try {
      const synced = await syncUserProfileFromTelegram();
      setProfile(synced);
      setPrefsText((synced.preferences ?? []).join(", "));
      setFields(Object.entries(synced.fields ?? {}).map(([key, value]) => ({ key, value })));
      if (synced.display_name) {
        window.dispatchEvent(new CustomEvent("xone-profile-updated", { detail: { displayName: synced.display_name } }));
      }
      setStatus({ text: "Profile synced from Telegram." });
      setTimeout(() => setStatus(null), 2500);
    } catch (err) {
      const msg = err instanceof Error ? err.message : "Failed to sync from Telegram";
      setStatus({
        text: msg.includes("404")
          ? "Restart agent-core server to enable /user-profile/sync-telegram endpoint."
          : msg,
        isError: true,
      });
    } finally {
      setSaving(false);
    }
  }

  const fieldLabelStyle = { display: "flex", flexDirection: "column" as const, gap: 4, fontSize: 12, color: "var(--x-text-2)" };

  return (
    <div style={{ marginTop: 12, paddingTop: 12, borderTop: "1px solid var(--x-border)" }}>
      {!profile ? (
        <div style={{ fontSize: 12, color: loadError ? "#e57373" : "var(--x-text-2)" }}>
          {loadError ? `Failed to load profile details: ${loadError}` : "Loading profile details…"}
        </div>
      ) : (
        <div style={{ display: "flex", flexDirection: "column", gap: 12 }}>
          <div style={{ display: "grid", gridTemplateColumns: "1fr 1fr", gap: 10 }}>
            <label style={fieldLabelStyle}>
              <span>City</span>
              <input
                placeholder="e.g., Gorontalo"
                value={profile.city ?? ""}
                onChange={(e) => setProfile({ ...profile, city: e.target.value })}
              />
            </label>
            <label style={fieldLabelStyle}>
              <span>Role / Title</span>
              <input
                placeholder="e.g., Researcher, Developer"
                value={profile.role ?? ""}
                onChange={(e) => setProfile({ ...profile, role: e.target.value })}
              />
            </label>
            <label style={fieldLabelStyle}>
              <span>Organization</span>
              <input
                placeholder="Company / university name"
                value={profile.organization ?? ""}
                onChange={(e) => setProfile({ ...profile, organization: e.target.value })}
              />
            </label>
            <label style={fieldLabelStyle}>
              <span>Language &amp; Style</span>
              <input
                placeholder="e.g., English, concise"
                value={profile.language ?? ""}
                onChange={(e) => setProfile({ ...profile, language: e.target.value })}
              />
            </label>
          </div>
          <label style={fieldLabelStyle}>
            <span>Preferences (comma-separated)</span>
            <input
              placeholder="e.g., concise, include code examples"
              value={prefsText}
              onChange={(e) => setPrefsText(e.target.value)}
            />
          </label>

          <div style={{ display: "flex", flexDirection: "column", gap: 6, paddingTop: 6, borderTop: "1px solid var(--x-border)" }}>
            <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", fontSize: 12, color: "var(--x-text-2)" }}>
              <span>Custom Fields</span>
              <button type="button" onClick={() => setFields((prev) => [...prev, { key: "", value: "" }])}>
                + Add field
              </button>
            </div>
            {fields.map((f, idx) => (
              <div key={idx} style={{ display: "flex", gap: 6 }}>
                <input
                  placeholder="Key (e.g., github, timezone)"
                  value={f.key}
                  onChange={(e) =>
                    setFields((prev) => prev.map((it, i) => (i === idx ? { ...it, key: e.target.value } : it)))
                  }
                  style={{ flex: 1 }}
                />
                <input
                  placeholder="Value"
                  value={f.value}
                  onChange={(e) =>
                    setFields((prev) => prev.map((it, i) => (i === idx ? { ...it, value: e.target.value } : it)))
                  }
                  style={{ flex: 1 }}
                />
                <button type="button" onClick={() => setFields((prev) => prev.filter((_, i) => i !== idx))}>
                  ✕
                </button>
              </div>
            ))}
          </div>

          <div style={{ display: "flex", gap: 10, alignItems: "center", flexWrap: "wrap" }}>
            <button onClick={() => void save()} disabled={saving}>
              {saving ? "Saving…" : "Save Profile"}
            </button>
            <button type="button" onClick={() => void handleSyncTelegram()} disabled={saving}>
              Sync from Telegram
            </button>
            {status && (
              <span style={{ fontSize: 12, color: status.isError ? "#e57373" : "var(--x-success)" }}>
                {status.text}
              </span>
            )}
          </div>
        </div>
      )}
    </div>
  );
}

function MemorySection() {
  const [instructions, setInstructions] = useState("");
  const [instructionsPath, setInstructionsPath] = useState("");
  const [globalMemories, setGlobalMemories] = useState<MemoryEntryItem[]>([]);
  const [newTopic, setNewTopic] = useState("");
  const [newContent, setNewContent] = useState("");
  const [status, setStatus] = useState("");

  async function refresh() {
    try {
      const [inst, mems] = await Promise.all([getGlobalInstructions(), listMemories(null, "global")]);
      setInstructions(inst.content);
      setInstructionsPath(inst.path);
      setGlobalMemories(mems.entries);
    } catch {
      // Agent server might still be starting up.
    }
  }

  useEffect(() => {
    void refresh();
  }, []);

  async function handleSaveInstructions() {
    setStatus("Saving...");
    try {
      const res = await saveGlobalInstructions(instructions);
      setInstructionsPath(res.path);
      setStatus("Saved");
      setTimeout(() => setStatus(""), 2500);
    } catch (e) {
      setStatus(`Error: ${e instanceof Error ? e.message : String(e)}`);
    }
  }

  async function handleAddMemory() {
    const topic = newTopic.trim();
    const content = newContent.trim();
    if (!topic || !content) return;
    await saveMemoryEntry({ topic, content, scope: "global" });
    setNewTopic("");
    setNewContent("");
    await refresh();
  }

  async function handleDeleteMemory(id: string) {
    await deleteMemoryEntry(id, "global");
    await refresh();
  }

  return (
    <section>
      <p style={{ fontSize: 12, color: "var(--x-text-2)", marginTop: 0 }}>
        Standing instructions and learned facts automatically injected into every Workspace and Non-Workspace conversation.
        {instructionsPath ? ` File: ${instructionsPath}` : ""}
      </p>
      <div style={{ display: "flex", flexDirection: "column", gap: 10 }}>
        <textarea
          rows={5}
          placeholder="Write global standing rules (e.g. Always reply in Indonesian, prefer concise diffs, use uv for Python)..."
          value={instructions}
          onChange={(e) => setInstructions(e.target.value)}
          style={{ width: "100%", boxSizing: "border-box", fontFamily: "monospace", fontSize: 12 }}
        />
        <div style={{ display: "flex", alignItems: "center", gap: 10 }}>
          <button onClick={() => void handleSaveInstructions()}>Save Global XMANDE.md</button>
          {status && <span style={{ fontSize: 12, color: "var(--x-success)" }}>{status}</span>}
        </div>

        <div style={{ marginTop: 8, paddingTop: 10, borderTop: "1px solid var(--x-border)" }}>
          <div style={{ fontSize: 13, fontWeight: 600, marginBottom: 6 }}>
            Global Learned Facts ({globalMemories.length})
          </div>
          <div style={{ display: "flex", gap: 6, marginBottom: 8 }}>
            <input
              placeholder="Topic (e.g. coding_style)"
              value={newTopic}
              onChange={(e) => setNewTopic(e.target.value)}
              style={{ width: 170 }}
            />
            <input
              placeholder="Fact to remember across all threads..."
              value={newContent}
              onChange={(e) => setNewContent(e.target.value)}
              style={{ flex: 1 }}
            />
            <button onClick={() => void handleAddMemory()}>Add</button>
          </div>
          {globalMemories.length === 0 ? (
            <div style={{ fontSize: 12, color: "var(--x-muted)" }}>No global memories stored yet.</div>
          ) : (
            <div style={{ display: "flex", flexDirection: "column", gap: 6 }}>
              {globalMemories.map((m) => (
                <div
                  key={m.id}
                  style={{
                    display: "flex",
                    justifyContent: "space-between",
                    alignItems: "flex-start",
                    gap: 8,
                    padding: "6px 8px",
                    borderRadius: 6,
                    background: "var(--x-l2)",
                    fontSize: 12,
                  }}
                >
                  <div>
                    <strong style={{ color: "var(--x-info)" }}>{m.topic}</strong>: {m.content}
                  </div>
                  <button
                    onClick={() => void handleDeleteMemory(m.id)}
                    style={{ fontSize: 11, padding: "2px 6px" }}
                  >
                    Delete
                  </button>
                </div>
              ))}
            </div>
          )}
        </div>
      </div>
    </section>
  );
}

function SettingsDropdown({
  id,
  title,
  subtitle,
  openSection,
  onToggle,
  children,
}: {
  id: string;
  title: string;
  subtitle?: string;
  openSection: string | null;
  onToggle: (id: string) => void;
  children: ReactNode;
}) {
  const isOpen = openSection === id;
  return (
    <div
      onMouseDown={(e) => e.stopPropagation()}
      style={{
        border: `1px solid ${isOpen ? "#4a90e2" : "var(--x-border-strong)"}`,
        borderRadius: 10,
        background: "var(--x-l1)",
        overflow: "hidden",
      }}
    >
      <button
        type="button"
        onClick={() => onToggle(id)}
        aria-expanded={isOpen}
        style={{
          width: "100%",
          display: "flex",
          alignItems: "center",
          justifyContent: "space-between",
          gap: 10,
          padding: "11px 14px",
          background: "transparent",
          border: "none",
          color: "inherit",
          cursor: "pointer",
          textAlign: "left",
        }}
      >
        <div style={{ display: "flex", flexDirection: "column", gap: 2 }}>
          <strong style={{ fontSize: 14 }}>{title}</strong>
          {subtitle && <span style={{ fontSize: 11, color: "var(--x-text-2)" }}>{subtitle}</span>}
        </div>
        <span style={{ fontSize: 12, color: "var(--x-text-2)" }}>{isOpen ? "▾" : "▸"}</span>
      </button>
      {isOpen && (
        <div style={{ padding: "12px 14px", borderTop: "1px solid var(--x-border)", background: "var(--x-l0, transparent)" }}>
          {children}
        </div>
      )}
    </div>
  );
}

export default function SettingsView() {
  const initial = loadLlmConfig();
  const [openSection, setOpenSection] = useState<string | null>(null);
  const [activeProvider, setActiveProvider] = useState(initial.provider);
  const [ollamaModel, setOllamaModel] = useState(
    initial.provider === "ollama" && initial.model ? initial.model : DEFAULT_LLM_MODEL,
  );
  const [ollamaInfo, setOllamaInfo] = useState<OllamaModelsResponse | null>(null);
  const [pullingModel, setPullingModel] = useState<string | null>(null);
  const [customPullModel, setCustomPullModel] = useState("");
  const [pullStatus, setPullStatus] = useState<string | null>(null);
  const [configuredMap, setConfiguredMap] = useState<Record<string, boolean>>({});
  const [apiKeyMap, setApiKeyMap] = useState<Record<string, string>>({});
  const [modelMap, setModelMap] = useState<Record<string, string>>(() =>
    initial.provider !== "ollama" && initial.model ? { [initial.provider]: initial.model } : {},
  );
  const [baseUrlMap, setBaseUrlMap] = useState<Record<string, string>>({});
  const [providerFilter, setProviderFilter] = useState("");
  const [homeCity, setHomeCity] = useState(() => getUserItem(HOME_CITY_KEY) ?? "");

  async function refreshOllama() {
    try {
      const info = await fetchOllamaModels();
      setOllamaInfo(info);
      if (info.models.length > 0 && !info.models.includes(ollamaModel)) {
        const picked = info.models[0];
        setOllamaModel(picked);
        if (activeProvider === "ollama") {
          saveLlmConfig("ollama", picked);
        }
      }
    } catch {
      setOllamaInfo({ available: false, models: [], base_url: "http://127.0.0.1:11434" });
    }
  }

  useEffect(() => {
    void refreshOllama();
    for (const p of PROVIDER_CATALOG) {
      agentApiKeyStatus(p.id)
        .then((ok) => setConfiguredMap((prev) => ({ ...prev, [p.id]: ok })))
        .catch(() => setConfiguredMap((prev) => ({ ...prev, [p.id]: false })));
      if (p.supportsBaseUrl) {
        fetchProviderUrl(p.id)
          .then((url) => {
            if (url) setBaseUrlMap((prev) => ({ ...prev, [p.id]: url }));
          })
          .catch(() => {});
      }
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  function selectProvider(provider: string) {
    setActiveProvider(provider);
    if (provider === "ollama") {
      saveLlmConfig("ollama", ollamaModel);
    } else {
      const customModel = (modelMap[provider] ?? "").trim();
      saveLlmConfig(provider, customModel || null);
    }
  }

  function handleModelChange(nextModel: string) {
    setOllamaModel(nextModel);
    if (activeProvider === "ollama") {
      saveLlmConfig("ollama", nextModel);
    }
  }

  async function installLocalModel(modelName: string) {
    const target = modelName.trim();
    if (!target || pullingModel) return;
    setPullingModel(target);
    setPullStatus(`Downloading ${target} via Ollama…`);
    try {
      await pullOllamaModel(target);
      await refreshOllama();
      setOllamaModel(target);
      if (activeProvider === "ollama") saveLlmConfig("ollama", target);
      setPullStatus(`Installed ${target}.`);
      if (target === customPullModel.trim()) setCustomPullModel("");
    } catch (err) {
      setPullStatus(`Install failed: ${err instanceof Error ? err.message : String(err)}`);
    } finally {
      setPullingModel(null);
    }
  }

  function handleCatalogModelChange(provider: string, nextModel: string) {
    setModelMap((prev) => ({ ...prev, [provider]: nextModel }));
    if (activeProvider === provider) {
      saveLlmConfig(provider, nextModel.trim() || null);
    }
  }

  async function saveCloudKey(provider: string) {
    const key = (apiKeyMap[provider] ?? "").trim();
    if (!key) return;
    await saveAgentApiKey(provider, key);
    setApiKeyMap((prev) => ({ ...prev, [provider]: "" }));
    setConfiguredMap((prev) => ({ ...prev, [provider]: true }));
  }

  async function clearCloudKey(provider: string) {
    await clearAgentApiKey(provider);
    setConfiguredMap((prev) => ({ ...prev, [provider]: false }));
  }

  async function saveCatalogBaseUrl(provider: string) {
    const url = (baseUrlMap[provider] ?? "").trim();
    await saveProviderUrl(provider, url);
  }

  const filterNeedle = providerFilter.trim().toLowerCase();
  const visibleCatalog = filterNeedle
    ? PROVIDER_CATALOG.filter(
        (p) => p.label.toLowerCase().includes(filterNeedle) || p.id.toLowerCase().includes(filterNeedle),
      )
    : PROVIDER_CATALOG;

  useEffect(() => {
    if (!openSection) return;
    const onOutside = () => setOpenSection(null);
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") setOpenSection(null);
    };
    window.addEventListener("mousedown", onOutside);
    window.addEventListener("keydown", onKey);
    return () => {
      window.removeEventListener("mousedown", onOutside);
      window.removeEventListener("keydown", onKey);
    };
  }, [openSection]);

  const toggleSection = (id: string) => setOpenSection((cur) => (cur === id ? null : id));

  return (
    <div style={{ maxWidth: 660, display: "flex", flexDirection: "column", gap: 10 }}>
      <SettingsDropdown
        id="profil"
        title="User Profile"
        subtitle="Account, phone numbers, email, role, preferences & Telegram sync"
        openSection={openSection}
        onToggle={toggleSection}
      >
        <AccountProfileSection />
        <UserProfileSection />
      </SettingsDropdown>

      <SettingsDropdown
        id="auth"
        title="Authentication Method"
        subtitle="OTP, PIN, password, or fingerprint (Windows Hello)"
        openSection={openSection}
        onToggle={toggleSection}
      >
        <AccountAuthSection />
      </SettingsDropdown>

      <SettingsDropdown
        id="llm"
        title="LLM Providers"
        subtitle={`Active: ${activeProvider}`}
        openSection={openSection}
        onToggle={toggleSection}
      >
        <section>
          <input
            value={providerFilter}
            onChange={(e) => setProviderFilter(e.target.value)}
            placeholder="Filter providers (e.g. openrouter, groq, xai, lmstudio, custom)..."
            style={{ width: "100%", marginBottom: 12, boxSizing: "border-box" }}
          />
        <div style={{ display: "flex", flexDirection: "column", gap: 14 }}>
          {(!filterNeedle || "ollama".includes(filterNeedle)) && (
            <div
              style={{
                padding: 12,
                borderRadius: 8,
                border: activeProvider === "ollama" ? "1px solid #4a90e2" : "1px solid var(--x-border-strong)",
                background: "var(--x-l1)",
              }}
            >
              <label style={{ display: "flex", alignItems: "center", gap: 8, cursor: "pointer" }}>
                <input
                  type="radio"
                  name="llm-provider"
                  checked={activeProvider === "ollama"}
                  onChange={() => selectProvider("ollama")}
                />
                <b>Ollama (Local)</b>
                <span style={{ fontSize: 12, color: ollamaInfo?.available ? "var(--x-success)" : "var(--x-warn)" }}>
                  — {ollamaInfo === null ? "checking…" : ollamaInfo.available ? "connected" : "offline"}
                </span>
              </label>
              <div style={{ marginTop: 8, marginLeft: 24, display: "flex", flexDirection: "column", gap: 6 }}>
                <div style={{ display: "flex", alignItems: "center", gap: 8 }}>
                  <span style={{ fontSize: 12, color: "var(--x-text-2)" }}>Model:</span>
                  {ollamaInfo && ollamaInfo.models.length > 0 ? (
                    <select value={ollamaModel} onChange={(e) => handleModelChange(e.target.value)}>
                      {ollamaInfo.models.map((m) => (
                        <option key={m} value={m}>
                          {m}
                        </option>
                      ))}
                    </select>
                  ) : (
                    <input
                      value={ollamaModel}
                      onChange={(e) => handleModelChange(e.target.value)}
                      placeholder="qwen2.5:3b"
                      style={{ width: 220 }}
                    />
                  )}
                  <button onClick={() => void refreshOllama()} title="Scan installed local Ollama models">Scan Local Models</button>
                </div>
                <div style={{ fontSize: 12, color: "var(--x-muted)" }}>
                  Endpoint: <code>{ollamaInfo?.base_url ?? "http://127.0.0.1:11434"}</code> (no API key required)
                </div>
                <div style={{ marginTop: 4, display: "flex", flexDirection: "column", gap: 6 }}>
                  <div style={{ fontSize: 12, color: "var(--x-text-2)" }}>One-click install local models (Ollama):</div>
                  <div style={{ display: "flex", gap: 6, flexWrap: "wrap" }}>
                    {[
                      { id: "qwen2.5:3b", label: "Qwen 2.5 3B (Fast)" },
                      { id: "qwen2.5-coder:7b", label: "Qwen 2.5 Coder 7B" },
                      { id: "llama3.2:3b", label: "Llama 3.2 3B" },
                      { id: "gemma3:4b", label: "Gemma 3 4B" },
                      { id: "deepseek-r1:7b", label: "DeepSeek R1 7B" },
                    ].map((preset) => {
                      const installed = Boolean(ollamaInfo?.models.some((m) => m === preset.id || m.startsWith(`${preset.id}:`)));
                      const busyThis = pullingModel === preset.id;
                      return (
                        <button
                          key={preset.id}
                          type="button"
                          disabled={!ollamaInfo?.available || Boolean(pullingModel) || installed}
                          onClick={() => void installLocalModel(preset.id)}
                          style={{ fontSize: 12 }}
                          title={installed ? "Already installed" : `Install ${preset.id}`}
                        >
                          {busyThis ? `Installing ${preset.id}…` : installed ? `${preset.label} ✓` : `Install ${preset.label}`}
                        </button>
                      );
                    })}
                  </div>
                  <div style={{ display: "flex", gap: 6, alignItems: "center" }}>
                    <input
                      value={customPullModel}
                      onChange={(e) => setCustomPullModel(e.target.value)}
                      placeholder="Other Ollama model (e.g. mistral:7b)"
                      style={{ width: 230, fontSize: 12 }}
                    />
                    <button
                      type="button"
                      disabled={!ollamaInfo?.available || Boolean(pullingModel) || !customPullModel.trim()}
                      onClick={() => void installLocalModel(customPullModel)}
                      style={{ fontSize: 12 }}
                    >
                      Install
                    </button>
                  </div>
                  {pullStatus && <div style={{ fontSize: 11, color: "var(--x-text-2)" }}>{pullStatus}</div>}
                </div>
              </div>
            </div>
          )}

          {visibleCatalog.map((p) => {
            const isConfigured = Boolean(configuredMap[p.id]);
            const isSelected = activeProvider === p.id;
            return (
              <div
                key={p.id}
                style={{
                  padding: 12,
                  borderRadius: 8,
                  border: isSelected ? "1px solid #4a90e2" : "1px solid var(--x-border-strong)",
                  background: "var(--x-l1)",
                }}
              >
                <label style={{ display: "flex", alignItems: "center", gap: 8, cursor: "pointer" }}>
                  <input
                    type="radio"
                    name="llm-provider"
                    checked={isSelected}
                    onChange={() => selectProvider(p.id)}
                  />
                  <b>{p.label}</b>
                  <span style={{ fontSize: 12, color: isConfigured || !p.requiresApiKey ? "var(--x-success)" : "var(--x-text-2)" }}>
                    — {isConfigured ? "configured" : p.requiresApiKey ? "not configured" : "no key required"}
                  </span>
                  {isConfigured && p.requiresApiKey && (
                    <button
                      type="button"
                      onClick={(e) => {
                        e.preventDefault();
                        void clearCloudKey(p.id);
                      }}
                      style={{ marginLeft: "auto", fontSize: 11, padding: "2px 8px" }}
                      title={`Remove saved ${p.label} API key`}
                    >
                      Clear
                    </button>
                  )}
                </label>

                {(isSelected || !isConfigured || p.supportsBaseUrl) && (
                  <div style={{ display: "flex", flexDirection: "column", gap: 8, marginTop: 8, marginLeft: 24 }}>
                    {isSelected && (
                      <div style={{ display: "flex", alignItems: "center", gap: 8 }}>
                        <span style={{ fontSize: 12, color: "var(--x-text-2)" }}>Model:</span>
                        <input
                          value={modelMap[p.id] ?? ""}
                          onChange={(e) => handleCatalogModelChange(p.id, e.target.value)}
                          placeholder={`default: ${p.defaultModel}`}
                          style={{ width: 280 }}
                        />
                      </div>
                    )}
                    {p.supportsBaseUrl && isSelected && (
                      <div style={{ display: "flex", alignItems: "center", gap: 8 }}>
                        <span style={{ fontSize: 12, color: "var(--x-text-2)" }}>Endpoint:</span>
                        <input
                          value={baseUrlMap[p.id] ?? ""}
                          onChange={(e) => setBaseUrlMap((prev) => ({ ...prev, [p.id]: e.target.value }))}
                          placeholder={p.defaultBaseUrl}
                          style={{ width: 260 }}
                        />
                        <button onClick={() => void saveCatalogBaseUrl(p.id)}>Save</button>
                      </div>
                    )}
                    {!isConfigured && (p.requiresApiKey || isSelected) && (
                      <div style={{ display: "flex", gap: 8 }}>
                        <input
                          type="password"
                          placeholder={p.placeholder}
                          value={apiKeyMap[p.id] ?? ""}
                          onChange={(e) => setApiKeyMap((prev) => ({ ...prev, [p.id]: e.target.value }))}
                          style={{ width: 300 }}
                        />
                        <button onClick={() => void saveCloudKey(p.id)}>Save</button>
                      </div>
                    )}
                  </div>
                )}
              </div>
            );
          })}
        </div>
      </section>
      </SettingsDropdown>

      <SettingsDropdown
        id="memory"
        title="Persistent Memory & Global Instructions (XMANDE.md)"
        subtitle="Global instructions and facts remembered across conversations"
        openSection={openSection}
        onToggle={toggleSection}
      >
        <MemorySection />
      </SettingsDropdown>

      <SettingsDropdown
        id="mcp"
        title="MCP Connectors"
        subtitle="External tool integration via Model Context Protocol"
        openSection={openSection}
        onToggle={toggleSection}
      >
        <McpConnectorsSection />
      </SettingsDropdown>

      <SettingsDropdown
        id="plugins"
        title="Plugins"
        subtitle="Install and manage XMANDE plugins (skills, slash commands, MCP)"
        openSection={openSection}
        onToggle={toggleSection}
      >
        <PluginsSection />
      </SettingsDropdown>

      <SettingsDropdown
        id="experience"
        title="Actuator Experience Memory"
        subtitle="Priority of actuators used successfully in previous tasks"
        openSection={openSection}
        onToggle={toggleSection}
      >
        <ExperienceMemorySection />
      </SettingsDropdown>

      <SettingsDropdown
        id="briefing"
        title="Daily Briefing"
        subtitle={homeCity ? `Weather city: ${homeCity}` : "Set city for daily weather"}
        openSection={openSection}
        onToggle={toggleSection}
      >
        <div style={{ display: "flex", gap: 8, alignItems: "center" }}>
          <span style={{ fontSize: 13, color: "var(--x-text-2)" }}>City for weather:</span>
          <input
            style={{ width: 200 }}
            placeholder="e.g. Gorontalo"
            value={homeCity}
            onChange={(e) => {
              setHomeCity(e.target.value);
              setUserItem(HOME_CITY_KEY, e.target.value.trim());
            }}
          />
        </div>
      </SettingsDropdown>

      <SettingsDropdown
        id="welcome"
        title="Welcome Screen"
        subtitle="Initial welcome screen appearance"
        openSection={openSection}
        onToggle={toggleSection}
      >
        <WelcomeSettingsSection />
      </SettingsDropdown>

      <SettingsDropdown
        id="servers"
        title="Servers"
        subtitle="Local agent-core & social backend endpoint URLs"
        openSection={openSection}
        onToggle={toggleSection}
      >
        <div style={{ display: "flex", flexDirection: "column", gap: 4, fontSize: 13 }}>
          <div>
            Agent (local): <code>{AGENT_BASE}</code>
          </div>
          <div>
            Social backend: <code>{SERVER_BASE}</code>
          </div>
        </div>
      </SettingsDropdown>
    </div>
  );
}
