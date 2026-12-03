# Rancangan Pemisahan Edisi XMANDE: Open Source (Community) vs Closed (Pro)

> Status: **Draft Arsitektur & Bisnis**

## 1. Tujuan Utama
Menjalankan dua edisi XMANDE secara paralel dari **satu inti codebase** (`desktop` + `agent-core`) tanpa duplikasi pengembangan:
1. **XMANDE Community (Open Source)** — membangun kepercayaan pengguna (*trust*), transparansi privasi/keamanan, dan adopsi luas oleh developer, akademisi, serta pengguna teknis.
2. **XMANDE Pro (Closed / Berlangganan)** — layanan siap pakai (*managed AI & communication*) dengan pengalaman instan lintas desktop & mobile tanpa perlu mengurus API key atau server sendiri.

---

## 2. Perbandingan Fitur & Model Akses

| Aspek | XMANDE Community (Open Source) | XMANDE Pro (Closed / Subscription) |
|---|---|---|
| **Login & Retensi** | Wajib login Telegram via `xmande.ladeep.id` (analisis retensi & profil) | Wajib login Telegram via `xmande.ladeep.id` (status langganan & kuota) |
| **Sumber LLM** | **0 token gratis.** Murni **BYOK** (input API key LLM sendiri di `keyring` lokal) & **Local AI** (Ollama / LM Studio) | **Gratis 100.000 token DeepSeek/bulan khusus Chat (non-workspace/tanpa eksekusi tool)** untuk pengguna aplikasi Pro, plus tier berlangganan (*Starter / Active Pro / Team*) untuk kerja agentic penuh di **AI Gateway `xone-server`** |
| **Workspace & Agent Lokal** | Penuh (Terminal, Browser, Subagents, MCP, Notepad, PDF, Spreadsheet, Whiteboard, OCR, Out-View/Miracast, SSH, Smart Home, IoT) | Penuh (sama + sinkronisasi lintas perangkat) |
| **Komunikasi Bawaan XMANDE** | Tidak termasuk / terkunci untuk edisi Pro | **Penuh:** XMANDE Chat, Kontak, WebRTC 1:1 Calls, Multi-Participant Meetings (`xone-coturn` TURN relay) |
| **Aplikasi Mobile (Android)** | Tidak tersedia | **Eksklusif untuk akun Pro** |
| **Secret Aplikasi Bawaan** | Tidak disertakan di repo publik | Disuntikkan hanya saat build resmi (`.env` / CI secrets) |

---

## 3. Arsitektur Teknis (Satu Core, Dua Build)

### A. Pemisahan Repositori & Kode
- **Repo Publik (Open Source / Source-Available):**
  - `app-version/agent-core`
  - `app-version/desktop`
  - Dokumentasi & SDK plugin/MCP.
  - Menggunakan *build-time feature flag* (mis. `VITE_EDITION=community` vs `VITE_EDITION=pro`).
- **Repo Privat (Closed / Infrastruktur):**
  - `app-version/server` (`xone-server`: Auth Telegram, Retention Analytics, AI Gateway/Metering, Subscription Billing, WebRTC Signaling).
  - Konfigurasi VPS, `coturn`, Nginx, dan pipeline rilis resmi (`.exe`, `.deb`, `.AppImage`, `.apk`).
  - Modul/layanan khusus Pro & Android client.

### B. Alur AI Gateway pada Edisi Pro
- API key penyedia LLM milik penyedia layanan **tidak pernah ditanam** di installer desktop maupun APK Android.
- Klien Pro mengirim request ke `https://xmande.ladeep.id/ai/...` dengan JWT user → `xone-server` memverifikasi status langganan & kuota → `xone-server` meneruskan ke provider LLM menggunakan key server yang aman.

---

## 4. Langkah Implementasi Bertahap (Ketika Siap Dieksekusi)
1. **Standarisasi Feature Flag (`community` vs `pro`)** di `desktop` & `agent-core` (menyembunyikan/mengunci tab Calls, Meetings, XMANDE Chat pada build `community`, sambil mempertahankan login Telegram untuk retensi).
2. **Penambahan Tabel Retensi & Langganan** di `xone-server` (mencatat `last_active_at`, `edition`, `plan`, kuota pemakaian).
3. **Pembangunan AI Gateway Endpoint** di `xone-server` + provider `xone_pro` di `agent-core`.
4. **Pemisahan Repo Publik & Pipeline Build Terpisah** (`Community` vs `Pro`).
5. **Pengembangan XMANDE Android** khusus pengguna Pro (lihat [android-mobile-plan.md](android-mobile-plan.md)).
