// Bundles agent-core and xone_server into standalone executables (PyInstaller,
// one-folder mode) under build/backend/, which electron-builder ships as
// resources/backend/. Needs `uv` on PATH; PyInstaller is pulled in per run.
import { spawnSync } from "node:child_process";
import { randomBytes } from "node:crypto";
import { existsSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const desktopDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const packagesDir = path.resolve(desktopDir, "..");
const distPath = path.join(desktopDir, "build", "backend");
const workPath = path.join(desktopDir, "build", "pyinstaller-work");

const BACKENDS = [
  {
    name: "xone-agent",
    dir: path.join(packagesDir, "agent-core"),
    entry: "packaging/xone_agent_entry.py",
    collect: ["xone_agent", "uvicorn", "telethon", "keyring", "anthropic", "ddgs"],
    // Packages with native libraries, models or templates that must ship whole:
    // speech (faster-whisper/CTranslate2 + its VAD model), OCR (RapidOCR models,
    // ONNX Runtime), web search's TLS client (primp), Word/PowerPoint templates.
    collectAll: ["faster_whisper", "ctranslate2", "onnxruntime", "rapidocr_onnxruntime", "primp"],
    collectData: ["docx", "pptx"],
    // keyring finds its Windows Credential Manager backend through package metadata.
    metadata: ["keyring"],
  },
  {
    name: "xone-server",
    dir: path.join(packagesDir, "server"),
    entry: "packaging/xone_server_entry.py",
    collect: ["xone_server", "uvicorn", "websockets", "sqlalchemy.dialects.sqlite"],
    collectAll: [],
    collectData: [],
    metadata: [],
  },
];

// `node scripts/build-backends.mjs xone-agent` rebuilds just that one.
const only = process.argv.slice(2);
const selected = (only.length ? BACKENDS.filter((b) => only.includes(b.name)) : BACKENDS).filter((b) => existsSync(b.dir));
for (const b of selected) rmSync(path.join(distPath, b.name), { recursive: true, force: true });
rmSync(path.join(distPath, "xone.defaults.env"), { force: true });

// Temporarily embed XOR-obfuscated app-level defaults into _bundled_defaults.py so
// PyInstaller compiles them into compressed bytecode inside xone-agent.exe (no plain-text .env).
const bundledDefaultsPath = path.join(packagesDir, "agent-core", "xone_agent", "_bundled_defaults.py");
const stubDefaultsSource = existsSync(bundledDefaultsPath) ? readFileSync(bundledDefaultsPath, "utf-8") : "";
const rootEnvPath = path.resolve(packagesDir, "..", ".env");
const BUNDLED_ENV_KEYS = new Set([
  "XONE_TELEGRAM_API_ID",
  "XONE_TELEGRAM_API_HASH",
  "TELEGRAM_API_ID",
  "TELEGRAM_API_HASH",
  "GOOGLE_OAUTH_CLIENT_ID",
  "GOOGLE_OAUTH_CLIENT_SECRET",
]);

function writeObfuscatedDefaults() {
  if (!existsSync(rootEnvPath)) return;
  const entries = [];
  for (const raw of readFileSync(rootEnvPath, "utf-8").split(/\r?\n/)) {
    const line = raw.trim();
    if (!line || line.startsWith("#") || !line.includes("=")) continue;
    const eq = line.indexOf("=");
    const key = line.slice(0, eq).trim();
    const val = line.slice(eq + 1).trim().replace(/^["']|["']$/g, "");
    if (BUNDLED_ENV_KEYS.has(key) && val) entries.push([key, val]);
  }
  if (!entries.length) return;
  const mask = randomBytes(32);
  const encoded = entries.map(([k, v]) => {
    const raw = Buffer.from(v, "utf-8");
    const xored = Array.from(raw, (b, i) => b ^ mask[i % mask.length]);
    return `    ${JSON.stringify(k)}: ${JSON.stringify(xored)},`;
  });
  const src = [
    '"""Build-time embedded defaults (XOR-obfuscated inside PyInstaller bytecode)."""',
    "from __future__ import annotations",
    "",
    `_M = bytes(${JSON.stringify(Array.from(mask))})`,
    "_D: dict[str, list[int]] = {",
    ...encoded,
    "}",
    "",
    "def get_default(key: str) -> str:",
    "    raw = _D.get(key)",
    "    if not raw:",
    '        return ""',
    '    return bytes(b ^ _M[i % len(_M)] for i, b in enumerate(raw)).decode("utf-8")',
    "",
  ].join("\n");
  writeFileSync(bundledDefaultsPath, src, "utf-8");
}

try {
  if (selected.some((b) => b.name === "xone-agent")) {
    writeObfuscatedDefaults();
  }
  for (const b of selected) {
    console.log(`\n=== Building ${b.name} ===`);
    const args = [
      "run",
      "--with",
      "pyinstaller",
      "pyinstaller",
      "--noconfirm",
      "--clean",
      "--log-level",
      "WARN",
      "--name",
      b.name,
      "--distpath",
      distPath,
      "--workpath",
      workPath,
      "--specpath",
      workPath,
      ...b.collect.flatMap((m) => ["--collect-submodules", m]),
      ...b.collectAll.flatMap((m) => ["--collect-all", m]),
      ...b.collectData.flatMap((m) => ["--collect-data", m]),
      ...b.metadata.flatMap((m) => ["--copy-metadata", m]),
      b.entry,
    ];
    const result = spawnSync("uv", args, { cwd: b.dir, stdio: "inherit", shell: process.platform === "win32" });
    if (result.status !== 0) {
      console.error(`${b.name} build failed (exit ${result.status}).`);
      process.exit(result.status ?? 1);
    }
  }
} finally {
  if (stubDefaultsSource) writeFileSync(bundledDefaultsPath, stubDefaultsSource, "utf-8");
}

rmSync(workPath, { recursive: true, force: true });
console.log(`\nBackends built into ${distPath}`);
