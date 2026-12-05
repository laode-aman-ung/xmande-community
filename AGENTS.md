# XMANDE Project Rules

- **UI & Application Labels (All Platforms):** All application UI labels, menus, buttons, dialogs, and system strings across Desktop, Mobile (Android/iOS), Web, and Server MUST ALWAYS be written in **English** (unless explicitly localized via dedicated locale files like `values-in/strings.xml`).
- **Edition Separation:**
  - **XMANDE Community (`xmande-community`, public Apache-2.0):** BYOK (user's own API keys) & Local AI (Ollama/LM Studio) only. Must NOT contain Pro-only COMMS (`calls`, `meeting`, `chat`, `contacts`) or Pro Managed AI Gateway modules.
  - **XMANDE Pro (`xmande`, private):** Includes COMMS (`Message`, `Contacts`, `Call`, `Meeting`), Managed AI Gateway & Subscription, and cross-device cloud chat sync.
  - Community (`com.xmande.community` / `"XMANDE Community"`) and Pro (`com.xmande.pro` / `"XMANDE"`) use separate `appId`, `productName`, `shortcutName`, and `userData` paths so they can be installed side-by-side.
- **Development Workflow:** During active development and UI/feature iteration, do **NOT** run full installer builds (`dist:pro`, `dist:community`, `dist:linux*`), upload binaries to VPS, push to GitHub repos, or publish GitHub Releases unless the user explicitly asks for a build/release. Prefer fast checks (`npm run typecheck`, `npm run dev`, or local debug APK install when testing on device).
