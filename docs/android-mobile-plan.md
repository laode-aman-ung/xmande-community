# Rancangan XMANDE Versi Mobile (Android)

> Status: **Draft Diskusi** (menunggu pengujian koneksi workstation pada versi desktop terlebih dahulu).

## 1. Model Akses & Positioning
- **Eksklusif untuk Pengguna Pro / Berlangganan (*Closed Edition*):**
  - Aplikasi Android hanya dapat digunakan oleh akun **Pro** (login Telegram via `xmande.ladeep.id` dengan status langganan aktif).
  - Pengguna tidak perlu input API key LLM sendiri di ponsel; seluruh permintaan AI dialirkan aman melalui **AI Gateway di `xone-server` (`xmande.ladeep.id`)** dengan kuota langganan.
  - Tanpa akses *workspace* / direktori PC lokal (*No-Workspace Mode*), berfokus sebagai **asisten pribadi, pusat komunikasi bawaan XMANDE, studio dokumen/presentasi mobile, dan remote control** yang ringan dan siap pakai.

---

## 2. Tiga Pilar Utama (Penyesuaian untuk Android)

### A. Agent Chat (No-Workspace Mode)
- Berfokus pada *research*, *drafting* dokumen/email/pesan, ringkasan, tanya-jawab, manajemen tugas/agenda, dan kontrol alat.
- Tanpa tool filesystem atau terminal lokal HP (lebih aman dan ringan).
- **Pilihan LLM (Managed Pro Gateway):**
  - Langsung memakai **AI Gateway terkelola di `xone-server` (`xmande.ladeep.id`)** sesuai paket langganan Pro—tanpa perlu konfigurasi atau input API key di ponsel.

### B. Semua Komunikasi (*Bawaan XMANDE + Omnichannel*)
- **Komunikasi Bawaan XMANDE (`xone-server` + `xone-coturn` di `xmande.ladeep.id`):**
  - **XMANDE Chat & Messaging:** Chat langsung antar sesama pengguna XMANDE (sinkron dengan akun desktop).
  - **Login Telegram & Sinkronisasi Kontak XMANDE:** Cari dan tambah kontak sesama pengguna XMANDE berdasarkan nomor HP atau `@username`.
  - **WebRTC 1:1 Audio/Video Calls & Multi-Participant Meetings:** Panggilan suara/video dan rapat online bawaan XMANDE — memanfaatkan kamera depan/belakang, mikrofon, speaker, dan notifikasi panggilan masuk (*push/foreground service*) di Android.
- **Integrasi Kanal Eksternal (Berbantuan AI):**
  - Inbox, ringkasan, dan balas pesan/email untuk **Telegram**, **WhatsApp**, dan **Gmail/IMAP**.

### C. Office & Visual Studio
- **Markdown & Notes** (termasuk render rumus KaTeX).
- **PDF Reader**.
- **Spreadsheet** (viewer & quick editor).
- **Whiteboard** (nyaman digunakan di layar sentuh / tablet untuk mengajar atau sketsa cepat saat rapat).

---

## 3. Saran Fitur Tambahan (Keunggulan Mobile-Native)

1. **Camera-First Document Scanner, OCR & Expense Capture**
   - Foto dokumen fisik, papan tulis kelas, atau struk belanja → otomatis dirapikan, di-OCR menjadi teks/Markdown/PDF, atau dicatat ke **Expenses / Notes**.
   - **QR Scanner** bawaan untuk pairing cepat atau membuka tautan/dokumen.

2. **Voice-First Assistant & Perekam Rapat/Kuliah**
   - Rekam suara rapat, seminar, atau materi ajar langsung dari HP (*Voice Recorder*), lalu agent membuatkan ringkasan, poin keputusan, dan *action items*.
   - Mode bicara cepat (*Push-to-Talk*) saat dalam perjalanan.

3. **Proactive Daily Briefing, Agenda & Pengingat Rapat/Cuaca**
   - Ringkasan agenda harian tiap pagi, pengingat rapat sebelum mulai, informasi cuaca, serta manajemen **Tasks & Calendar** lewat notifikasi Android.

4. **Presentation Remote ("Clicker + Catatan Pembicara") untuk XMANDE Desktop**
   - Saat presentasi atau mengajar memakai XMANDE Desktop yang terhubung ke proyektor/TV (*Out-View*), HP Android berfungsi sebagai **remote slide & layar catatan pribadi** secara nirkabel.

5. **Smart Home, BLE & Remote Workstation Bridge**
   - Kontrol **Smart Home** (Home Assistant & MQTT) dan perangkat **Bluetooth (BLE)** sekitar.
   - Memantau atau memicu perintah ke **SSH Workstations** / **XMANDE Desktop di rumah atau kantor** secara jarak jauh saat dibutuhkan.

---

## 4. Catatan Arsitektur Android
- Tidak mem-bundle PyInstaller/Python (~300 MB) ke dalam APK.
- Autentikasi Telegram, kontak, dan signaling WebRTC langsung terhubung ke `https://xmande.ladeep.id`.
- Agent chat di Android berjalan ringan langsung ke API LLM pilihan pengguna (atau melalui *remote agent* milik pengguna sendiri jika butuh akses workstation PC dari jarak jauh).

---

## 5. Pertanyaan Penentu Arah Berikutnya
- Apakah **XMANDE Android** diposisikan sebagai **aplikasi mandiri (*standalone mobile client*)**, atau sekaligus **pendamping/remote untuk XMANDE Desktop** (clicker presentasi & bridge ke workstation)?
