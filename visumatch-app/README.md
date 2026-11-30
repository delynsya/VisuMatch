# visumatch-app

This template should help get you started developing with Vue 3 in Vite.

## Recommended IDE Setup

[VS Code](https://code.visualstudio.com/) + [Vue (Official)](https://marketplace.visualstudio.com/items?itemName=Vue.volar) (and disable Vetur).

## Recommended Browser Setup

- Chromium-based browsers (Chrome, Edge, Brave, etc.):
  - [Vue.js devtools](https://chromewebstore.google.com/detail/vuejs-devtools/nhdogjmejiglipccpnnnanhbledajbpd)
  - [Turn on Custom Object Formatter in Chrome DevTools](http://bit.ly/object-formatters)
- Firefox:
  - [Vue.js devtools](https://addons.mozilla.org/en-US/firefox/addon/vue-js-devtools/)
  - [Turn on Custom Object Formatter in Firefox DevTools](https://fxdx.dev/firefox-devtools-custom-object-formatters/)

## Customize configuration

See [Vite Configuration Reference](https://vite.dev/config/).

## Project Setup

```sh
npm install
```

### Compile and Hot-Reload for Development

```sh
npm run dev
```

### Compile and Minify for Production

```sh
npm run build
```

## Prasyarat Ekspor Video (FFmpeg)

Fitur **Export video MP4** di VisuMatch dirender di server oleh `core-api` menggunakan FFmpeg, bukan di browser. Pastikan FFmpeg dan FFprobe tersedia di mesin server.

### Windows

Pilihan instalasi:

```powershell
# Opsi 1: winget (disarankan)
winget install --id Gyan.FFmpeg -e --accept-source-agreements --accept-package-agreements

# Opsi 2: Chocolatey
choco install ffmpeg -y

# Opsi 3: manual
# Unduh build Windows dari https://www.gyan.dev/ffmpeg/builds/
# Ekstrak, lalu tambahkan folder bin ke PATH.
```

Tutup dan buka ulang terminal, lalu verifikasi:

```powershell
ffmpeg -version
ffprobe -version
```

Jika FFmpeg tidak ingin dimasukkan ke PATH, set path absolut di `core-api/.env`:

```env
FFMPEG_PATH=C:\ffmpeg\bin\ffmpeg.exe
FFPROBE_PATH=C:\ffmpeg\bin\ffprobe.exe
```

Catatan:
- Tanpa FFmpeg, endpoint ekspor mengembalikan `503 FFMPEG_NOT_FOUND` dengan pesan yang jelas.
- File ekspor sementara disimpan di `storage/exports/` dan dibersihkan otomatis setelah `EXPORT_RETENTION_HOURS` (default 6 jam).
- Detail endpoint dan konfigurasi ada di `core-api/README.md`.
