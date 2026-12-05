# XMANDE — Rencana Pengembangan Lanjutan: Siklus Hidup Dokumen & AI Document Intelligence

Dokumen ini mencatat arsitektur fitur lanjutan penanganan dokumen di **XMANDE** (Desktop & Android), mencakup siklus hidup dokumen penuh serta dua kapabilitas AI utama: **AI Document Generation** dan **AI Document Evaluation**.

---

## 1. Siklus Hidup Dokumen (Core + Supporting Pillars)

### A. Empat Pilar Utama (Core Features)
1. **Membuat (Create)**
   - Memulai dokumen baru dari nol (*blank canvas* / Markdown / DOCX / PDF) atau dari **template** siap pakai (surat resmi, laporan, kontrak, notulen).
   - Terintegrasi dengan **Scanner PDF** & **Scanner Image** (input dari kamera/galeri → dokumen digital rapi & *searchable*).
2. **Membaca (Read)**
   - Antarmuka *viewer* terpadu untuk PDF, DOCX, XLSX, PPTX, Markdown, TXT, dan gambar dengan navigasi halaman, zoom, pencarian teks (*in-document search*), serta mode presentasi/cast.
3. **Mengedit (Update)**
   - Mengubah isi teks, format, tabel, anotasi, serta melacak riwayat revisi (*version history* / *diff* antar versi).
4. **Mengevaluasi (Review / Comment)**
   - Memberikan komentar per bagian/halaman, menandai kesalahan atau bagian yang perlu perbaikan, serta menilai kelayakan dokumen sebelum disetujui.

### B. Dua Pilar Pendukung Wajib (Store & Move)
5. **Menyimpan & Mengorganisir (Store & Organize)**
   - Penyimpanan lokal (Community) dan sinkronisasi cloud lintas perangkat (Pro).
   - Struktur **folder**, **tag/label**, metadata (status: *Draft / Review / Approved*), serta **pencarian global** (*full-text search* termasuk isi PDF hasil OCR).
   - **Studio Session & Workspace File Resolver:** Sesi kerja terfokus di mana asisten AI terikat langsung pada berkas aktif di workspace.
6. **Membagikan & Mengesahkan (Share & Approve)**
   - Ekspor lintas format (PDF, DOCX, Markdown, JPG) dengan **Pipeline Konversi & Typesetting (Pandoc + LaTeX)** untuk dokumen berstandar cetak/akademik.
   - Pengaturan hak akses kolaborasi (**Pro / COMMS**): *View Only*, *Commenter*, *Editor*.
   - Alur persetujuan (**Approval workflow**) dan **tanda tangan digital** / stempel pengesahan.

---

## 2. Konteks Membuat Dokumen (AI Document Generation)

Empat pola input agar pengguna dapat membuat dokumen dari yang paling cepat hingga yang paling terstruktur:

1. **Prompt Only**
   - Untuk *drafting* cepat atau ide awal.
   - Contoh: *"Buatkan surat izin cuti tahunan 3 hari."*
2. **Prompt + Template / Contoh (Few-Shot)**
   - Pengguna memilih template atau melampirkan contoh dokumen lama agar AI meniru format, struktur bagian, dan gaya bahasa standar perusahaan/instansi.
3. **Prompt + Dokumen Referensi / Data (RAG / Context-Based)**
   - Pengguna melampirkan catatan rapat, hasil scan PDF/OCR, spreadsheet data mentah, atau dokumen referensi lain; AI merangkum dan menyusun dokumen baru berbasis data faktual tersebut.
4. **Prompt + Parameter / Formulir Terstruktur**
   - Aplikasi menyediakan form isian (misal: *Nama, Jabatan, Tanggal, Tujuan, Nada Bahasa: Formal/Semi-Formal/Santai*) yang di balik layar dirangkai sistem menjadi *structured prompt* yang konsisten.

### Kapabilitas Tambahan Penulisan & Transformasi Dokumen
- **Manajemen Sitasi & Restyle:** Dukungan format sitasi dan daftar pustaka standar (APA 7th, IEEE, Vancouver, Harvard, MLA, dll.) beserta fitur pengubahan gaya sitasi otomatis.
- **Penulisan Dokumen Panjang Bertahap:** Penyusunan *outline* → *drafting* per bab secara terkontrol *(di luar workflow riset khusus seperti Systematic Review PRISMA yang dipisahkan sebagai modul/layanan tersendiri)*.
- **Transformasi Dokumen → Presentasi & MindMap:** Mengubah dokumen atau transkrip rapat langsung menjadi **Slide Deck (PPTX)** atau **MindMap** visual.

---

## 3. Konteks Menilai Dokumen (AI Document Evaluation)

Empat mode penilaian dengan pemisahan jelas antara **Kriteria Acuan** dan **Format Output**:

1. **Prompt Only (Quick Review)**
   - Penilaian umum secara cepat.
   - Contoh: *"Cek apakah dokumen ini sudah sopan, ringkas, dan jelas."*
2. **Dokumen + Panduan / SOP / Regulasi (Knowledge Base)**
   - AI mencocokkan isi dokumen dengan aturan baku (misal: pedoman PUEBI/EYD, regulasi hukum, kebijakan internal, atau SOP perusahaan) dan menunjuk pasal/poin yang melanggar.
3. **Dokumen + Rubrik / Format Penilaian (Scoring Matrix)**
   - Menghasilkan output terstruktur (JSON/tabel):
     - **Skor numerik** (misal 1–100 per aspek + skor total),
     - **Status kelayakan** (*Lulus / Perlu Revisi / Ditolak*),
     - **Daftar poin kekurangan & saran perbaikan** yang dapat ditindaklanjuti.
4. **Dokumen + Dokumen Pembanding (Comparison / Diff)**
   - AI membandingkan dokumen versi baru dengan versi sebelumnya (atau dokumen acuan) untuk memverifikasi apakah seluruh poin revisi sudah diperbaiki dan tidak ada regresi isi.

---

## 4. Pemetaan Kondisi XMANDE Saat Ini & Tahapan Implementasi

### Fondasi yang Sudah Tersedia
- **Desktop & Android Viewer:** Membuka PDF, DOCX, XLSX, PPTX, TXT/MD, dan gambar (`OfficeScreen.kt` / `PDFView` / `MarkdownView`).
- **Digitalisasi Fisik (Android):** `Scanner PDF` (multi-halaman, ML Kit Document Scanner, A4 boundary crop, local shadow removal, OCR & Searchable PDF) dan `Scanner Image` (simpan JPG ke Galeri & share).
- **AI Chat Context:** `read_document`, `ocr_image`, serta pengiriman teks/konteks dokumen langsung ke AI Chat (*Ask AI*).

### Usulan Tahapan Pengembangan
1. **Fase 1 — Organisasi & Template (Create + Store & Organize):**
   - Pustaka *Document Templates* + *Structured Form Builder* (Prompt + Parameter).
   - Folder, tag, status dokumen (*Draft / In Review / Approved*), dan pencarian isi dokumen (termasuk hasil OCR).
2. **Fase 2 — AI Generator & AI Evaluator Panel (Create + Review):**
   - Wizard **Generate Document** (4 mode: Prompt, Few-Shot Template, RAG Referensi, Form Terstruktur).
   - Panel **Evaluate Document** (4 mode: Quick Prompt, Knowledge Base/SOP, Scoring Matrix dengan skor 1–100 & status, serta Version Diff).
3. **Fase 3 — Kolaborasi, Hak Akses & Pengesahan (Share & Approve — Pro):**
   - Komentar/anotasi per paragraf/halaman.
   - Berbagi lewat COMMS dengan hak akses (*View / Comment / Edit*), alur *Approval*, dan tanda tangan digital.

---

## 5. Scope & Prioritas Edisi (Keputusan Saat Ini)

- **Fokus Awal: XMANDE Pro (Desktop + Android) saja.**
  - Seluruh fitur penanganan dokumen lanjutan pada roadmap ini (Fase 1–3, AI Document Generation, AI Document Evaluation, Studio Session, Pandoc/LaTeX, Sitasi, serta Sinkronisasi & Approval) dikembangkan dan diuji terlebih dahulu untuk **XMANDE Pro** di Desktop, Android, dan `xone_server`.
- **XMANDE Community (`xmande-community`):**
  - **Belum diintegrasikan** pada tahap ini. Tidak ada modul penanganan dokumen lanjutan yang dimasukkan ke edisi Community sebelum versi Pro selesai dan tervalidasi.
