# VisuMatch Core API (Backend Service)

Core API VisuMatch adalah service backend utama untuk manajemen proyek, autentikasi, upload A-Roll, orkestrasi pipeline pencocokan AI B-Roll, pencarian b-roll manual (eksternal via Pexels & Pixabay, serta internal asset), timeline editor, dan ekspor timeline (XML/EDL).

## Tech Stack
- **Node.js 24** (dikembangkan & diuji di **v24.22.0**; minimum yang didukung **20**) & **TypeScript**
- **Fastify** (Web framework berperforma tinggi)
- **Prisma ORM** + **MySQL 8**
- **Zod** untuk validasi schema
- **JWT & bcrypt** untuk auth & role guard
- **Axios** untuk integrasi internal service & provider
- **Vitest** untuk unit & integration test
- **OpenAPI / Swagger** (`/docs`)

---

## 1. Setup & Menjalankan

### Persyaratan
- Node.js >= 20.x
- MySQL 8.x berjalan di localhost:3306

### Langkah Instalasi
```bash
cd core-api

# Install dependencies
npm install

# Konfigurasi environment
cp .env.example .env

# Generate Prisma Client
npx prisma generate

# Sinkronkan schema ke MySQL (atau gunakan prisma db push)
npx prisma db push

# Jalankan Seeder (Akun Admin & Creator bawaan)
npm run prisma:seed
```

### Akun Seeder Bawaan
- **Admin**:
  - Username: `admin`
  - Password: `password123`
- **Creator**:
  - Username: `creator`
  - Password: `password123`

### Menjalankan Server
```bash
# Mode Development (auto-reload)
npm run dev

# Mode Build & Production
npm run build
npm start
```
Dokumentasi OpenAPI Swagger interaktif dapat diakses di:
`http://localhost:3000/docs`

---

## 2. Endpoint API (Prefix `/api/v1`)

### Auth
- `POST /auth/login` - Login username/password -> JWT token
- `GET /auth/me` - Ambil profil pengguna saat ini

### Pengaturan Akun (butuh Bearer token)
Semua endpoint memakai `authenticate`. Endpoint bertanda Creator juga memakai `authorizeRole(['Creator'])`.

- `PATCH /auth/profile` - Ubah `username` (3–50 karakter, huruf/angka/garis bawah, unik). Mengembalikan token baru.
- `POST /auth/avatar` - Upload avatar `multipart/form-data` field `file`; hanya PNG/JPEG/WEBP, maks 2 MB. Disimpan di `storage/avatars/`.
- `DELETE /auth/avatar` - Hapus avatar.
- `GET /auth/me/avatar?token=<jwt>` - Stream avatar milik user yang login (dipakai `<img>`).
- `POST /auth/change-password` - Body `{ current_password, new_password }`; validasi kekuatan (min 8, huruf+angka), rate limit 5/jam. Menaikkan `token_version` dan mengembalikan token baru; sesi lain otomatis logout.
- `POST /auth/logout-all` - Keluarkan semua perangkat dengan menaikkan `token_version`.
- `POST /auth/change-email/verify-current` - Body `{ current_email }`; memverifikasi email akun yang diketik user. Jika tidak cocok, respons generik `EMAIL_MISMATCH` tanpa membocorkan email asli. Rate limit 10/jam + batas percobaan salah per user.
- `POST /auth/change-email/request` - Body `{ current_email, new_email }`; verifikasi ulang `current_email` lalu kirim OTP 6 digit ke email baru. Rate limit 5/jam + jeda 60 detik. Email baru disimpan sementara di `pending_email`.
- `POST /auth/change-email/verify` - Body `{ code }`; verifikasi OTP `purpose='change_email'`, lalu terapkan email baru dan naikkan `token_version`.
- `DELETE /auth/change-email` - Batalkan permintaan ganti email.
- `GET /auth/subscription` - Plan efektif (`free`/`premium`), `plan_expires_at`, `days_remaining`, `is_lifetime`.
- `POST /auth/subscription/upgrade` (Creator) - Premium 30 hari; memperpanjang dari tanggal berakhir bila masih aktif.
- `POST /auth/subscription/cancel` (Creator) - Kembali ke Free sekarang dan hapus tanggal berakhir.
- `DELETE /auth/account` (Creator) - Body `{ password }`; hapus semua project + file terkait, lalu soft-delete akun (`is_active=false`, anonimisasi username/email). Admin tidak diizinkan.

Catatan keamanan:
- Respons user (`/auth/me`, login, dll.) hanya mengirim `masked_email`/`masked_pending_email`, bukan alamat email lengkap.
- `authenticate` memeriksa `token_version` dan `is_active`, sehingga token lama otomatis tidak berlaku setelah ganti password, ganti email, logout-all, atau hapus akun.
- Plan kedaluwarsa (`plan_expires_at` lampau) diperlakukan sebagai `free`, termasuk pada endpoint export.

### Premium & Pembayaran (Midtrans Sandbox)
Plan:
- **Free**: ekspor 720p + watermark, 3 ekspor/hari, maks 5 project.
- **Premium**: 720p/1080p tanpa watermark, 30 ekspor/hari, maks 50 project.
- Paket Premium: 1 bulan Rp 49.000, 2 bulan Rp 97.000, 3 bulan Rp 144.900. Trial 7 hari sekali per akun.

Konfigurasi (`core-api/.env`):
```env
# Pembayaran Midtrans Snap asli (tidak ada mode simulasi)
MIDTRANS_MOCK=false
MIDTRANS_MODE=sandbox
MIDTRANS_SERVER_KEY=SB-Mid-server-xxxx
MIDTRANS_CLIENT_KEY=SB-Mid-client-xxxx
MIDTRANS_SNAP_URL=https://app.sandbox.midtrans.com/snap/snap.js
MIDTRANS_API_BASE=https://api.sandbox.midtrans.com
MIDTRANS_SNAP_BASE=https://app.sandbox.midtrans.com
MIDTRANS_VERIFY_STATUS=true
MIDTRANS_EXPIRY_MINUTES=1440

FREE_DAILY_EXPORT_LIMIT=3
PREMIUM_DAILY_EXPORT_LIMIT=30
FREE_MAX_PROJECTS=5
PREMIUM_MAX_PROJECTS=50
PREMIUM_TRIAL_DAYS=7
EXPIRY_REMINDER_DAYS=3
```

Catatan keamanan:
- `MIDTRANS_SERVER_KEY` hanya dipakai di backend dan tidak pernah dikirim ke frontend.
- `MIDTRANS_CLIENT_KEY` dikirim ke frontend lewat `GET /billing/config` setelah login (tidak di-hardcode di source).
- Nominal selalu dihitung di server dari `PREMIUM_PACKAGES`; nilai dari frontend diabaikan.

### Webhook Midtrans di localhost (ngrok / cloudflared)

Midtrans tidak bisa menjangkau `localhost`, jadi untuk menguji notifikasi sungguhan buka tunnel:

```powershell
# Opsi 1: ngrok
ngrok http 3000
# contoh URL publik: https://abcd-1234.ngrok-free.app

# Opsi 2: cloudflared
cloudflared tunnel --url http://localhost:3000
# contoh URL publik: https://random-words.trycloudflare.com
```

Lalu di dashboard **Midtrans Sandbox** → **Settings → Payment → Notification URL**, isi:

```
https://<url-tunnel>/api/v1/billing/notification
```

Simpan. Setiap perubahan status transaksi (settlement/pending/expire/cancel) akan dikirim ke URL itu. Karena `MIDTRANS_VERIFY_STATUS=true`, server juga menarik ulang status dari Core API sebelum mengaktifkan plan.

Jika webhook tidak tersedia (mis. tanpa tunnel), frontend tetap memakai fallback `POST /billing/transactions/:orderId/sync` saat popup Snap ditutup / polling, yang membaca status langsung dari Core API.

Endpoint:
- `GET /billing/plans` (publik) - daftar paket, harga, trial, dan batas plan.
- `GET /billing/config` (auth) - `client_key`, `snap_url`, `is_sandbox`, `configured`.
- `POST /billing/checkout` (Creator) - Body `{ months: 1|2|3, auto_renew: boolean }`; membuat transaksi pending + Snap token. Harga dari server.
- `GET /billing/trial/eligibility` (Creator) - `{ eligible, offer_upgrade, trial_days, trial_used, ever_purchased, trial_ends_at, trial_active }`.
- `POST /billing/trial` (Creator) - Klaim trial Premium sekali per akun. Ditolak bila `trial_used`/`ever_purchased`/sudah premium.
- `GET /billing/transactions` (Creator) - Riwayat pembayaran.
- `GET /billing/transactions/:orderId` (Creator) - Status satu transaksi dari database.
- `POST /billing/transactions/:orderId/sync` (Creator) - Tarik status terbaru dari Midtrans Core API (fallback webhook).
- `POST /billing/notification` (publik) - Webhook Midtrans; verifikasi `signature_key` SHA512 + kecocokan nominal. Plan hanya berubah setelah status `settlement`/`capture` valid.

Perilaku:
- Plan efektif = Premium berbayar **atau** trial aktif (`plan=premium` dengan `plan_expires_at` di masa depan). Dipakai untuk ekspor 1080p dan watermark.
- Trial menyimpan `trial_used`, `trial_started_at`, `trial_ends_at`; pembelian berbayar menandai `ever_purchased=true`.
- Auto-renew berupa invoice pengingat otomatis, bukan penagihan diam-diam. Saat H-3 job periodik membuat transaksi renewal pending + email.
- Premium/trial kedaluwarsa otomatis kembali ke Free lewat job periodik dan `effectivePlan()`.
- Tombol batal langganan hanya mematikan auto-renew; Premium tetap aktif sampai `plan_expires_at`.

### Projects
- `POST /projects` - Buat proyek baru
- `GET /projects` - List proyek (Creator melihat miliknya, Admin melihat semua)
- `GET /projects/:id` - Detail proyek lengkap dengan Transcripts & Timeline EDL
- `DELETE /projects/:id` - Hapus proyek (cascade ke semua relasi & file fisik media)
- `PUT /projects/:id/ai-settings` - Update setting bahasa (`id`/`en`) dan sensitivity level (1-5)

### Upload & Pipeline
- `POST /projects/:id/aroll` - Upload file A-Roll (multipart stream) -> otomatis menjalankan pipeline background:
  1. **Transcribe** -> memanggil ai-service `/v1/transcribe` -> simpan `Transcripts`
  2. **Keywords Extract** -> memanggil ai-service `/v1/keywords/extract` -> simpan `Extracted_Keywords`
  3. **Fetch B-Roll** -> mencari klip stock video dari provider aktif (`pexels` / `pixabay`, memprioritaskan Pexels jika keduanya aktif dengan fallback ke Pixabay) sesuai keyword -> simpan `External_BRoll`
  4. **Sync Timeline** -> sinkronisasi timestamp ke track V2 `Timeline_EDL`
- `GET /projects/:id/pipeline-status` - Polling status pipeline (idle, processing, completed, failed)
- `POST /projects/:id/keywords/extract` - Trigger ekstraksi keyword manual
- `POST /projects/:id/broll/fetch` - Trigger fetch B-Roll manual
- `POST /projects/:id/timeline/sync` - Trigger sync timeline manual

### Pencarian Manual B-Roll
- `GET /search/broll?q=<teks>&source=all|external|internal&page=1&per_page=12&orientation=landscape`
  - Normalisasi query via ai-service `/v1/query/normalize` (timeout 3 detik dengan fallback otomatis query asli)
  - Pencarian eksternal memakai provider aktif (`pexels` atau `pixabay`, fallback Pixabay jika Pexels kosong/error) & Internal Assets via `Promise.allSettled`
  - Format respon seragam dengan penanganan graceful warning
- `POST /projects/:id/timeline/from-search`
  - Memasukkan hasil pencarian (external/internal) ke Timeline EDL
  - Validasi tumpang tindih (overlap conflict 409) dan batas durasi A-Roll (422)

### B-Roll Legal Sources: Unduhan & SSRF Pinning

Sumber berlisensi terbuka (Wikimedia Commons, Internet Archive) diunduh ke
`storage/broll/` dan diverifikasi ulang lisensinya saat ditambahkan (otomatis
maupun manual). Batas yang berlaku:

- `BROLL_MAX_DOWNLOAD_MB` (default 100) — klip yang ukuran deklarasinya sudah
  melebihi batas disaring **sebelum** diunduh.
- `BROLL_MAX_DURATION_SEC` (default 300) — durasi deklarasi di atas batas juga
  disaring sebelum unduh.
- `BROLL_DOWNLOAD_TIMEOUT_MS` (default 120000) — batas waktu per unduhan.
- `BROLL_DOWNLOAD_ALLOWED_HOSTS` — allowlist host (`upload.wikimedia.org`,
  `archive.org` dan subdomainnya).
- `BROLL_USER_AGENT` — wajib deskriptif (nama aplikasi + kontak).

Jika sebuah kandidat gagal diunduh, matcher mencoba **kandidat peringkat
berikutnya** untuk segmen yang sama (tetap patuh batas pemakaian ulang 2x dan
aturan relevansi), lalu menampilkan satu ringkasan kegagalan, mis.
`7 klip dilewati: terlalu besar (4), waktu habis (2), ditolak sumber (1).`

#### Perilaku `lookup` Node (penting untuk upgrade Node)

Unduhan memakai `https.request` dengan DNS **pinned** (hasil `resolvePinnedAddress`
yang menolak alamat privat/loopback/link-local) untuk mencegah DNS rebinding.
Sejak **Node 20+**, Node memanggil `lookup(hostname, options, callback)` dengan
`options.all === true` dan mengharapkan callback berbentuk
`callback(null, [{ address, family }])`. Bentuk lama `callback(null, address,
family)` hanya dipakai saat `options.all` falsy. Mengembalikan bentuk lama saat
`all: true` membuat Node melempar `Invalid IP address: undefined` (gejala: semua
unduhan Wikimedia/IA gagal instan). Implementasi ada di
`src/integrations/broll/urlGuard.ts` (`createPinnedLookup`), dengan unit test dan
tes integrasi `https.request` nyata (sertifikat uji di `tests/fixtures/tls/`).
Verifikasi TLS tidak pernah dimatikan: SNI/servername tetap memakai hostname asli
dan `rejectUnauthorized` tetap default (`true`).

### Async Auto-Generate B-Roll + Transcription Timeout

`POST /projects/:id/auto-broll` is now an **asynchronous job** (like auto
subtitle): it returns `202 { job_id }` immediately, and the client polls
`GET /projects/:id/auto-broll/:jobId` for stage/progress (analyzing,
transcribing, selecting/preparing clip n/m, writing timeline). Progress reflects
the real Whisper transcription (per completed audio chunk) with an ETA. A job
can be cancelled with `POST /projects/:id/auto-broll/:jobId/cancel`; jobs are
scoped to the owning project + user (others get 404).

Transcription runs as an ai-service job (`/v1/transcribe/jobs`) so a long song
no longer blocks one request. Key points:

- **Timeout scales with audio length**, not a fixed 5 minutes:
  `timeout = max(BROLL_TRANSCRIBE_TIMEOUT_MS, durationSec * 1000 *
  BROLL_TRANSCRIBE_TIMEOUT_FACTOR)` (defaults 180000 / 8 → a 200s song gets
  ~1,600,000 ms). The same rule applies to auto subtitle (shared path).
- **Cancellation/timeout cancels the ai-service job**, so Whisper stops instead
  of running to completion with no result.
- **Transcription cache** keyed by `media_id | language | whisper_model |
  content-hash` (24h, `TRANSCRIBE_CACHE_TTL_SEC`). Re-generating or adding
  subtitles for the same audio (same model/language) reuses the result; changing
  the file or the model invalidates it.
- Concurrency is bounded by `BROLL_MAX_CONCURRENT_JOBS` (core-api) and
  `MAX_CONCURRENT_TRANSCRIBE` (ai-service). Slots are always released on
  success/failure/cancel/timeout, and no half-made timeline clips are written
  (the timeline is written atomically at the end).

Open-source sources & download budgets (auto-generate only):

- `BROLL_AUTO_USE_OPEN_SOURCES` (default `true`): when `false`, Wikimedia/
  Internet Archive are **not** used by auto-generate. Manual search and
  `/search` are unaffected.
- `BROLL_AUTO_MAX_DOWNLOAD_MB` (default `30`): smaller per-clip size cap for
  auto-generate, pre-filtered from provider metadata **before** any download.
- `BROLL_AUTO_DOWNLOAD_TIMEOUT_MS` / `BROLL_AUTO_TOTAL_DOWNLOAD_TIMEOUT_MS`:
  per-download and total download time budget. On timeout/failure the matcher
  falls back to the next ranked candidate (still respecting the 2x reuse cap and
  relevance rules).
- `BROLL_AUTO_MAX_HEAVY_DOWNLOADS` (default `4`): max heavy open-source
  downloads per generate.
- Failures are collapsed into one generic summary (e.g. `7 klip dilewati:
  terlalu besar (4), waktu habis (2), ditolak sumber (1).`) that never includes
  URLs, hostnames, or storage paths.

> Benchmark on this machine (CPU, `WHISPER_MODEL=base`): `compute_type=default`
> ~3.2 s for 60 s / ~5.4 s for 200 s audio; `int8` ~2.0 s / ~3.5 s. Word
> overlap default-vs-int8 ≈ 0.85 (60 s) / 0.75 (200 s). If `WHISPER_DEVICE=auto`
> picks a CUDA device whose cuBLAS DLLs are missing, transcription can hang;
> `WHISPER_DEVICE=cpu` is the safe choice on such machines (not changed by
> default).

### Auto Subtitle (Whisper + Gemini cleanup)

Subtitle yang BENAR-BENAR sesuai audio. Whisper adalah satu-satunya sumber teks
dan waktu; Gemini hanya merapikan (pecah baris, tanda baca/kapitalisasi, atau
terjemahan bila dipilih) dan **tidak boleh menambah/mengingat lirik**.

Alur:
1. `POST /projects/:id/auto-subtitle` (Creator, pemilik proyek) → `202 { job_id }`.
   Body opsional: `{ audioLanguage: 'auto'|'id'|'en'|..., subtitleLanguage: 'id'|... }`.
2. Worker: transkripsi Whisper → bersihkan halusinasi/pengulangan → pecah baris
   (≤ `SUBTITLE_MAX_CHARS`, durasi `SUBTITLE_MIN_CUE_SEC`..`SUBTITLE_MAX_CUE_SEC`)
   → (opsional) Gemini merapikan/terjemah → validasi → selesai.
3. `GET /projects/:id/auto-subtitle/:jobId` → status + progres + hasil. Job
   hanya bisa dibaca oleh **project dan user yang sama** (selain itu 404).
4. `POST /projects/:id/auto-subtitle/:jobId/cancel` → batalkan.

Aturan:
- `MOCK_MODE=true` (atau `MOCK_AI=true`) → ditolak `422` dengan pesan
  "Transkripsi palsu aktif (MOCK_MODE), matikan untuk subtitle sungguhan".
- Jeda tanpa vokal > `SUBTITLE_INSTRUMENTAL_GAP_SEC` (default 3 dtk) →
  "♪ Instrumen ♪". Bila seluruh lagu instrumen → satu baris selama lagu.
  Confidence rendah → "♪ Musik ♪" (tidak menebak lirik).
- Validasi Gemini toleran: perbaikan ejaan/kapitalisasi/tanda baca diterima;
  kata yang benar-benar baru → hasil dibuang, fallback ke Whisper. Respons
  Gemini yang diblokir/terpotong (finish reason selain normal) → fallback.
  Mode terjemahan: jumlah & waktu baris harus sama dengan sumber.
- Hasil jadi klip teks pada track teks (bisa digeser/dipotong/diganti gaya,
  ikut preview) dan tersimpan permanen di editor-state; ekspor merendernya
  lewat jalur ASS yang sudah ada.
- Label sumber: "Transkripsi: Whisper, perapian: Gemini" atau
  "Transkripsi: Whisper, tanpa Gemini (mode cadangan)" + alasan.

Konfigurasi (non-rahasia): `SUBTITLE_MAX_CHARS`, `SUBTITLE_MAX_LINES`,
`SUBTITLE_MIN_CUE_SEC`, `SUBTITLE_MAX_CUE_SEC`, `SUBTITLE_INSTRUMENTAL_GAP_SEC`,
`SUBTITLE_INSTRUMENTAL_TEXT`, `SUBTITLE_MUSIC_TEXT`,
`SUBTITLE_MAX_AUDIO_DURATION_SEC`, `SUBTITLE_MAX_LINES_TOTAL`.

Catatan `WHISPER_MODEL` (di ai-service): default tetap `base`. Opsi
`small`/`medium` lebih akurat untuk lagu tetapi lebih lambat dan lebih boros
RAM (lihat `ai-service/.env.example`). Transkripsi dibatasi oleh
`MAX_CONCURRENT_TRANSCRIBE` di ai-service; core-api juga membatasi job subtitle
bersamaan.

### Timeline Editing
- `GET /projects/:id/timeline` - Ambil semua klip EDL proyek
- `PATCH /projects/:id/timeline/:edlId` - Ubah posisi `start_pos`, `end_pos`, `track_layer` (dengan deteksi overlap 409)
- `DELETE /timeline/:edlId` - Menghapus satu klip dari timeline EDL (mengembalikan 200 dengan `edl_id`, 404 jika tidak ditemukan, 403 jika bukan pemilik proyek)
- `POST /timeline/:edlId/regenerate` - Regenerasi klip via ai-service alternative keyword & provider aktif (Pexels / Pixabay)
- `POST /timeline/local-asset` - Pasang aset internal langsung ke timeline

### Export

#### Prasyarat FFmpeg (Windows)
Ekspor video memakai FFmpeg di server, bukan browser. Pasang FFmpeg + FFprobe:

```powershell
winget install --id Gyan.FFmpeg -e --accept-source-agreements --accept-package-agreements
# atau
choco install ffmpeg -y
```

Verifikasi:

```powershell
ffmpeg -version
ffprobe -version
```

Alternatif tanpa PATH, set di `core-api/.env`:

```env
FFMPEG_PATH=C:\ffmpeg\bin\ffmpeg.exe
FFPROBE_PATH=C:\ffmpeg\bin\ffprobe.exe
EXPORT_RETENTION_HOURS=6
EXPORT_CONCURRENCY=1
EXPORT_WATERMARK_TEXT=VisuMatch
```

Jika FFmpeg tidak ditemukan:
- Server mencatat error saat startup.
- `POST /projects/:id/export/video` mengembalikan `503 FFMPEG_NOT_FOUND` dengan pesan yang bisa ditampilkan ke user.

#### Plan & watermark
- Plan dibaca dari kolom `Users.plan` di database, bukan dari body request.
- `free` → hanya `720p`, watermark `VisuMatch`.
- `premium` → `720p` atau `1080p`, tanpa watermark.
- `POST /auth/upgrade-premium` mengubah plan user yang sedang login menjadi `premium` secara langsung (untuk alur upgrade di dialog export).

#### Endpoint
- `GET /projects/:id/export/options` - Opsi ekspor sesuai plan: `plan`, `ratio`, `format`, `watermark`, daftar `resolutions` beserta `allowed`, `default_file_name`.
- `POST /projects/:id/export/video` - Mulai ekspor async. Body:
  ```json
  {
    "resolution": "720p",
    "file_name": "video-final",
    "format": "mp4"
  }
  ```
  Respons `202`:
  ```json
  { "jobId": 12, "job": { "job_id": 12, "status": "queued", "progress": 0 } }
  ```
- `GET /exports/:jobId` - Status job: `queued`, `rendering`, `done`, `failed`, beserta `progress` (0-100), `error_message`, `download_available`.
- `GET /exports/:jobId/download` - Download file MP4. Jika file sudah dibersihkan → `410 EXPORT_FILE_EXPIRED`.
- `GET /projects/:id/exports` - Riwayat ekspor proyek (maks 50 terbaru).
- `GET /projects/:id/export/timeline?format=xml|edl` - Download timeline **Final Cut Pro XML** atau **CMX3600 EDL**.

#### Pipeline render
- Queue in-process (concurrency default 1) agar render tidak memblokir request lain.
- Klip B-Roll eksternal diunduh ke temp `storage/exports/tmp-*`.
- Filter FFmpeg menyusun:
  - `trim` + `scale` + `crop` + `fps` per klip B-Roll.
  - `concat` sesuai urutan timeline; celah diisi video A-Roll (jika ada) atau frame hitam.
  - `atrim` + `volume` + `afade` + `adelay` untuk audio, lalu `amix`.
  - Teks/caption dan watermark dibuat sebagai file **ASS** (`ass` filter).
- Progress dibaca dari `ffmpeg -progress pipe:1`.
- File akhir disimpan di `storage/exports/<jobId>.mp4`.
- File kedaluwarsa dibersihkan otomatis setiap jam berdasarkan `EXPORT_RETENTION_HOURS`; baris riwayat tetap disimpan dengan `file_path` dikosongkan.

#### Error yang ditangani
- `FFMPEG_NOT_FOUND` → FFmpeg tidak terpasang / tidak ada di PATH.
- `CLIP_DOWNLOAD_FAILED` → klip B-Roll gagal diunduh.
- `ASSET_FILE_MISSING` / `CLIP_SOURCE_MISSING` → sumber klip tidak ditemukan.
- `DURATION_MISMATCH` → klip B-Roll melebihi durasi A-Roll.
- `TIMELINE_OVERLAP` → klip B-Roll saling tumpang tindih.
- `FFMPEG_RENDER_FAILED` → render gagal; stderr FFmpeg dicatat di log server dan user menerima pesan ramah + ID job.

### Admin Modul
- `GET/POST/PUT/DELETE /admin/assets` - Manajemen Internal Assets lokal (DELETE ditolak 409 jika aset sedang terpasang di EDL)
- `GET/POST /admin/api-keys` - Konfigurasi API keys (`pexels`, `pixabay`, `gemini`/`openai`). Disimpan terenkripsi AES-256-GCM dan di-mask di response.
  - Untuk `pixabay`: Menguji key dengan request ringan `https://pixabay.com/api/videos/?key=<API_KEY>&q=test&per_page=3`. Status 200 disimpan terenkripsi, 400/401/403 ditolak.
  - Contoh body request:
    ```json
    {
      "provider_name": "pixabay",
      "api_key": "12345678-abcdef0123456789abcdef012",
      "is_active": true
    }
    ```
    atau Pexels:
    ```json
    {
      "provider_name": "pexels",
      "api_key": "YOUR_PEXELS_API_KEY",
      "is_active": true
    }
    ```
- `GET /assets` - Akses read-only internal assets untuk Creator.

---

## 3. Testing
Jalankan test suite menggunakan Vitest:
```bash
npm test
```
