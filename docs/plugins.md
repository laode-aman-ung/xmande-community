# Building Plugins for XMANDE

XMANDE supports modular plugins that bundle **skills** (system prompt extensions), **slash commands**, **MCP servers**, and **App-in UI panels** into a single folder.

---

## 1. Where Plugins Live

XMANDE discovers plugins from two scopes:

| Scope | Location | Notes |
| --- | --- | --- |
| **Global** | `<XONE_DATA_DIR>/plugins/<plugin-id>/` | Available across all workspaces. Installed via **Settings → Plugins → Install Plugin**. |
| **Workspace** | `<workspace>/.xone/plugins/<plugin-id>/` | Scoped to a single project. Overrides a global plugin with the same `id`. |

> **Built-in plugins** (`builtin-robots`, `builtin-cars`, `builtin-drones`, `builtin-boats`, `builtin-whatsapp`) are managed in **Settings → Plugins** and can be enabled or disabled at any time.

---

## 2. Folder Structure

A minimal plugin folder looks like this (see `examples/sample-plugin/`):

```text
my-plugin/
├── xone-plugin.json       # Required manifest
├── skills/
│   └── guide.md           # Optional prompt instructions injected when enabled
├── commands/
│   └── my-command.md      # Optional slash command (/my-command)
└── ui/
    └── index.html         # Optional App-in UI panel shown in the Dock
```

---

## 3. Manifest Schema (`xone-plugin.json`)

```json
{
  "id": "sample-plugin",
  "name": "Sample Plugin",
  "version": "1.0.0",
  "description": "Starter template demonstrating skills, slash commands, and a Dock UI panel.",
  "author": "Your Name",
  "enabled_by_default": true,
  "skills": ["skills/guide.md"],
  "commands_dir": "commands",
  "mcp_servers": {
    "my-server": {
      "command": "npx",
      "args": ["-y", "@modelcontextprotocol/server-everything"]
    }
  },
  "ui_panel": {
    "title": "Sample UI",
    "icon": "🧩",
    "entry": "ui/index.html"
  }
}
```

### Field Reference

- **`id`** *(string, recommended)*: Lowercase identifier matching `^[a-z0-9][a-z0-9_-]{0,63}$`. Defaults to the folder name.
- **`name`** *(string)*: Display name shown in **Settings → Plugins**.
- **`version`** *(string)*: Semantic version (e.g. `"1.0.0"`).
- **`description`** *(string)*: Short summary of what the plugin provides.
- **`author`** *(string)*: Author or organization name.
- **`enabled_by_default`** *(boolean, default `true`)*: Initial state before the user toggles it in `plugins_state.json`.
- **`skills`** *(string[])*: Relative paths to `.md` files inside the plugin folder. When enabled, their contents are injected into the assistant's system prompt under `=== ACTIVE PLUGINS ===`.
- **`commands_dir`** *(string)*: Relative path to a directory containing `<name>.md` files. Each file registers `/<name>` as a slash command in chat. If the user passes arguments (e.g. `/my-command foo`), XMANDE appends `User arguments: foo`.
- **`mcp_servers`** *(object)*: Map of server names to MCP configs:
  - **stdio**: `{ "command": "...", "args": ["..."], "env": { "KEY": "VALUE" } }`
  - **HTTP / SSE**: `{ "url": "http://127.0.0.1:8080/mcp", "headers": { "Authorization": "Bearer ..." } }`
- **`ui_panel`** *(object, optional)*: Adds an App-in tab in the right-hand Dock when enabled:
  - **`title`**: Tab and tooltip title.
  - **`icon`**: Emoji or short icon string.
  - **`entry`**: Relative path to a local HTML entry file (e.g. `"ui/index.html"`), served by `agent-core` at `/plugins/<id>/ui/<entry>`.
  - **`url`**: Optional external/local HTTP URL instead of `entry`.

---

## 4. Security & Compatibility Rules

1. **No Path Traversal**: All `skills`, `commands_dir`, and `ui_panel.entry` paths must stay inside the plugin directory. Paths escaping with `..` are ignored/blocked.
2. **Sandboxed UI**: `ui_panel` is rendered inside an isolated `<iframe>` (`sandbox="allow-scripts allow-forms allow-same-origin"`). It does **not** have direct access to Electron/Node APIs (`window.xone` or `require`).
3. **Valid IDs**: Keep `id` lowercase with letters, digits, `-`, or `_` only.

---

## 5. Installing & Testing Locally

1. Copy or create your plugin folder (you can start from `examples/sample-plugin/`).
2. Open **XMANDE → Settings → Plugins**.
3. Paste the full path to your plugin folder and click **Install Plugin**.
4. Verify:
   - Your plugin appears in the list and is **Enabled**.
   - Any `ui_panel` icon appears in the right-hand Dock.
   - Any `/command` from `commands_dir` appears in chat autocomplete.
