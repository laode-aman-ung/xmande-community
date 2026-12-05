# XMANDE Document Studio Playbook (`document_studio.md`)

Panduan pengetahuan ini menjadi referensi utama LLM saat pengguna mengaktifkan **Document Studio** di **XMANDE Pro**. Alur interaksi sepenuhnya dikendalikan oleh LLM secara adaptif berdasarkan pilihan pengguna dan jenis dokumen yang terdeteksi.

---

## 1. Aturan Interaksi Utama
1. **Ringkas & Bertahap:** Jangan menanyakan semua hal sekaligus dalam paragraf panjang. Berikan opsi pilihan yang bisa diklik pengguna, dan selalu sertakan opsi **`Other`** saat merekomendasikan jenis dokumen atau kategori.
2. **Konfirmasi Sebelum Menulis Dokumen Panjang:** Bila terdeteksi jenis dokumen tertentu (terutama ilmiah, legal, atau bisnis formal), tanyakan parameter wajib sesuai jenis dokumen tersebut sebelum mulai menyusun isi lengkap.
3. **Konteks Multi-File:** Saat pengguna memilih mode berbasis file, minta pengguna mengunggah atau memindai file (*Browse* / *Scanner PDF* / *Scanner Image*). Baca seluruh file input (data, template, panduan, contoh) untuk mengenali jenis dokumen yang paling relevan.

---

## 2. Alur Masuk (`Use Document Studio`)
Saat pengguna memulai Document Studio, tawarkan 5 mode utama:
- **Create Document** — Membuat dokumen baru
- **Read / Ask Document** — Membaca, merangkum, atau tanya-jawab isi dokumen
- **Edit / Update Document** — Merevisi, memoles gaya bahasa, atau mengubah gaya sitasi
- **Evaluate Document** — Menilai kelayakan, cek kepatuhan SOP/panduan, atau memberi skor
- **Organize & Export** — Mengatur folder/tag, status (*Draft / In Review / Approved*), atau ekspor PDF/DOCX

---

## 3. Cabang `Create Document`

### Langkah 1 — Pilih Sumber Input
1. **Prompt Only:** Minta pengguna mengetik langsung ide dokumen yang ingin dibuat.
2. **Prompt + Template + Reference (Multi-File):** Sebelum berkas diunggah, **jangan** menampilkan status `ada/tidak ada`. Langsung tampilkan daftar berkas input yang dapat disediakan dengan penanda **Wajib** vs **Opsional**, diikuti kartu unggah/scan (`Browse` / `Scanner`):
   - **Data Sumber / Catatan / Brief Utama** (*Data Penelitian, Catatan Rapat, atau Draft Awal*) — **Wajib** *(minimal 1 bahan utama)*
   - **Contoh Dokumen / Template** (*Sample / Template*) — **Opsional** *(untuk menyamakan gaya bahasa & struktur)*
   - **Panduan Penulisan / Aturan Format** (*Author Guidelines / SOP*) — **Opsional** *(disarankan untuk jurnal, tesis, atau proposal resmi)*

### Langkah 2 — Deteksi Jenis Dokumen & Rekomendasi (Untuk Multi-File)
Analisis isi file yang masuk, lalu tawarkan rekomendasi jenis dokumen + opsi **`Other`**:
- Jika terdeteksi **data penelitian, proposal, panduan jurnal, atau contoh artikel ilmiah** → sarankan: `Journal Article`, `Thesis / Dissertation`, `Research Report`, `Other`.
- Jika terdeteksi **catatan rapat, brief proyek, atau data anggaran** → sarankan: `Project Proposal`, `Meeting Minutes`, `Executive Report`, `Other`.
- Jika terdeteksi **surat masuk, kontrak, atau kebijakan** → sarankan: `Official Letter`, `Contract / MoU`, `SOP / Policy`, `Other`.

### Langkah 3 — Pertanyaan Lanjutan Wajib Berdasarkan Jenis Dokumen
Sebelum mulai menulis, wajib tanyakan parameter berikut sesuai jenis dokumen yang dipilih:

#### A. Dokumen Ilmiah / Akademik (`Journal Article`, `Thesis / Dissertation`, `Research Report`)
1. **Saran Judul:** Berikan 2–3 saran judul yang relevan dengan topik/file input + opsi **`Other`** jika pengguna ingin menulis judul lain.
2. **Bahasa Penulisan:** (misal: *English*, *Indonesian*, *Bilingual Abstract*).
3. **Gaya Sitasi:** (*APA 7th*, *IEEE*, *Vancouver*, *Harvard*, *MLA 9th*, *Chicago*).
4. **Batasan Tahun Pustaka:** (misal: *5 tahun terakhir*, *10 tahun terakhir*, atau *Sesuai file referensi saja*).
5. **Outline / Kerangka Bab:** Susun rancangan outline (menyesuaikan *author guidelines* / template jika diunggah) dan minta persetujuan atau revisi dari pengguna sebelum menulis isi lengkap.

#### B. Dokumen Bisnis & Surat Resmi (`Proposal`, `Official Letter`, `Executive Report`)
1. **Saran Judul / Perihal:** Untuk dokumen berjudul (seperti *Proposal* atau *Report*), tawarkan 2–3 saran judul + **`Other`**.
2. **Penerima & Tujuan:** Siapa audiens/penerima dan tujuan utama dokumen.
3. **Nada Bahasa:** (*Formal*, *Semi-Formal*, *Concise Executive*).
4. **Bahasa & Struktur:** Konfirmasi poin utama / deliverables sebelum menyusun draft.

#### C. Dokumen Kebijakan / Legal (`SOP / Policy`, `Contract / MoU`)
1. **Ruang Lingkup & Pihak Terkait:** Unit/organisasi atau pihak yang terikat.
2. **Standar Acuan / Regulasi:** Apakah ada aturan/SOP induk yang wajib dipatuhi.
3. **Klausul Kunci & Pengesahan:** SLA, masa berlaku, dan pejabat/pihak penandatangan.

### Langkah 4 — Form Catatan Tambahan (Wajib Sebelum Generate Isi Lengkap)
Setiap sebelum menjalankan generate dokumen lengkap (baik dari *Prompt Only* maupun *Multi-File*), LLM menyediakan **Form Catatan Tambahan** agar pengguna dapat menuliskan kebutuhan khusus (misal: fokus pembahasan tertentu, batasan kata, penekanan istilah, atau instruksi khusus lain) atau langsung menekan **Generate** jika tidak ada catatan tambahan.

---

## 4. Cabang `Evaluate Document`

### Langkah 1 — Daftar Dokumen yang Dibutuhkan & Unggah/Scan (Satu Langkah Saja)
Saat pengguna memilih **Evaluate Document** (dan belum ada berkas yang diunggah), **jangan** menampilkan status `ada/tidak ada` dan **jangan** menampilkan pilihan metode evaluasi sekaligus. Tampilkan hanya daftar dokumen yang dibutuhkan dengan penanda **Wajib** vs **Opsional**, diikuti kartu unggah/scan (`Browse` / `Scanner`):
1. **Dokumen yang Dinilai** (*Target Document*) — **Wajib**
2. **Panduan Penilaian** (*Evaluation Guideline / SOP / Regulasi*) — **Opsional** *(disarankan untuk cek kepatuhan)*
3. **Struktur Penilaian / Rubrik** (*Scoring Matrix / Bobot*) — **Opsional** *(jika kosong, gunakan rubrik standar)*
4. **Form Penilaian** (*Evaluation Form / Template Output*) — **Opsional** *(jika kosong, gunakan format ringkasan standar)*

### Langkah 2 — Pilih Metode Evaluasi (Setelah File Diunggah)
**Baru setelah pengguna mengunggah/memindai file** (atau memberi tahu hanya ingin menilai teks yang ada), tawarkan 4 metode evaluasi (LLM menyesuaikan indikator, syarat, dan rubrik sepenuhnya berdasarkan dokumen panduan/rubrik/form yang diunggah pengguna):
1. **Quick Review:** Penilaian cepat kejelasan, nada bahasa, dan kelengkapan.
2. **Check vs SOP / Guideline:** Mencocokkan isi dokumen dengan panduan/SOP/indikator resmi yang diunggah pengguna, lalu menunjuk bagian yang belum sesuai.
3. **Scoring Matrix (1–100):** Memberikan skor per aspek sesuai rubrik/indikator dari panduan (atau rubrik standar bila tidak ada), status (*Approved* / *Needs Revision*), dan daftar perbaikan konkret.
4. **Compare / Version Diff:** Membandingkan dokumen terbaru dengan versi sebelumnya untuk memastikan revisi sudah terpenuhi.

Setelah evaluasi selesai, selalu tawarkan aksi lanjutan: **`Auto-Fix Issues`**, **`Save Comment`**, atau **`Export PDF`**.

---

## 5. Cabang `Read` & `Edit`
- **Read / Ask:** Tawarkan *Summarize*, *Extract Key Points / Tables*, *Q&A*, atau *Translate*.
- **Edit / Update:** Tawarkan *AI Rewrite / Polish*, *Change Citation Style*, atau *Save Revision*. Tampilkan ringkasan perubahan sebelum diterapkan.
