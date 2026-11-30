# Crunchyroll Subtitle

Extension Chrome (MV3) yang menerjemahkan subtitle Inggris Crunchyroll ke Indonesia, lalu menampilkannya **di atas** subtitle asli.

Original tetap di bawah (tidak diubah). Terjemahan = overlay terpisah.

## Pasang

1. `cp .env.example .env`, isi key, lalu `node scripts/build.mjs` (atau `npm run build`).
2. `chrome://extensions` → Developer mode → **Load unpacked** → pilih folder ini.
3. Buka episode Crunchyroll. Overlay terjemahan muncul di atas subtitle asli.

Ikon toolbar = tombol on/off. Aktif: berwarna + badge `ID`. Nonaktif: abu-abu + tanpa badge.
Hover ikon menampilkan status terakhir (`video terdeteksi`, `net:812`, `error: …`).

`.env` dibaca sekali saat build, hasilnya jadi `src/config.json`. Ubah `.env` → `npm run build` → reload extension.
API key tidak pernah masuk UI.

## Konfigurasi

| `.env` | Isi |
|---|---|
| `LLM_MODEL` | `deepseek/deepseek-v4.1-flash` |
| `LLM_API_URL` | `https://api.commandcode.ai/provider/v1` (otomatis + `/chat/completions`) |
| `LLM_API_KEY` | key provider |
| `LLM_HEADER` | JSON, mis. `{"User-Agent":"ai-translator/1.0"}` |

`.env` dan `src/config.json` masuk `.gitignore` — key tidak ikut ter-commit.

Header terlarang browser (mis. `User-Agent`) diabaikan diam-diam, tidak menggagalkan request.

## Alur

```mermaid
flowchart LR
  A[hook.js MAIN world<br/>patch fetch/XHR] -->|playback JSON / file subtitle| B[content.js<br/>parse VTT/ASS]
  B -->|1,2 relay cross-frame| C[background.js]
  C -->|siar ke semua frame| B
  B -->|batch 60 string| C
  C -->|terjemahan + cache| B
  B -->|rAF + currentTime| D[overlay div<br/>bottom 17vh]
```

- Sumber cue, berurutan: file subtitle dari respons `/playback/v4/.../play` (endpoint subtitle Crunchyroll), `video.textTracks`, `<track src>`, lalu teks DOM.
- File subtitle diambil dari jaringan page sendiri (cookie + signature tetap valid). Tidak menyentuh video/DRM.
- Teks bisa tertangkap di frame berbeda dari video → diteruskan lewat service worker, disiarkan ke semua frame tab.
- File VTT atau ASS didukung; tag styling dibuang, timing dipertahankan.
- Cache terjemahan per string di `chrome.storage.local` (maks 3000 entri), jadi tonton ulang = instan.

## Debug kalau overlay tidak muncul

Hover ikon toolbar → tooltip berisi status terakhir.

- `video terdeteksi`, `net:812`, `menerjemah 60/812`, `error: …`.
- `diag` (`src:` / `cue:` / `track:` / `que:`) ikut di console, prefix `[subx]`.

## Batas yang diketahui

- Subtitle in-band DASH (dikirim sebagai segmen video, bukan fetch) tidak bisa diambil; jalur DOM jadi cadangan.
- API key tersimpan di `src/config.json` (lokal) dan/atau `chrome.storage.local`; keduanya per profil Chrome.
- Playback JSON harus lewat `fetch`/XHR di frame yang sama dengan page (bukan Web Worker). Kalau tidak tertangkap, jalur DOM jadi cadangan.
- Batch diterjemah berurutan: ±14 panggilan untuk episode 22 menit. Overlay aktif bertahap selama diterjemah.
- `src/hook.js` bersifat sementara ikut semua frame; kalau player pindah iframe, overlay mengikuti frame yang punya `<video>`.

## Icon

`icons/icon.svg` sumbernya; PNG 16/32/48/128 sudah ikut repo. Regenerate:

```sh
cd icons && for s in 16 32 48 128; do magick -background none -density 384 icon.svg -resize ${s}x${s} icon${s}.png; done
```

## Test parser

```sh
node test/parse.test.mjs
```