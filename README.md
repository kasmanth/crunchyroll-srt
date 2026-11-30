# Crunchyroll Subtitle

Chrome extension (MV3) that translates Crunchyroll's English subtitles into Indonesian and displays them **above** the original subtitles.

The original stays below (unchanged). The translation is a separate overlay.

## Install

1. `cp .env.example .env`, fill in the key, then run `node scripts/build.mjs` (or `npm run build`).
2. `chrome://extensions` → Developer mode → **Load unpacked** → select this folder.
3. Open a Crunchyroll episode. The translation overlay appears above the original subtitles.

The toolbar icon is the on/off button. Active: colored + `ID` badge. Inactive: gray + no badge.
Hovering the icon shows the last status (`video terdeteksi`, `net:812`, `error: …`).

`.env` is read once at build time and written to `src/config.json`. Change `.env` → `npm run build` → reload the extension.
The API key never enters the UI.

## Configuration

| `.env` | Contents |
|---|---|
| `LLM_MODEL` | `deepseek/deepseek-v4.1-flash` |
| `LLM_API_URL` | `https://api.commandcode.ai/provider/v1` (appends `/chat/completions` automatically) |
| `LLM_API_KEY` | provider key |
| `LLM_HEADER` | JSON, e.g. `{"User-Agent":"ai-translator/1.0"}` |

`.env` and `src/config.json` are in `.gitignore` — keys are never committed.

Headers forbidden by the browser (e.g. `User-Agent`) are silently dropped and do not fail the request.

## Flow

```mermaid
flowchart LR
  A[hook.js MAIN world<br/>patch fetch/XHR] -->|playback JSON / subtitle file| B[content.js<br/>parse VTT/ASS]
  B -->|1,2 relay cross-frame| C[background.js]
  C -->|broadcast to all frames| B
  B -->|batch 60 strings| C
  C -->|translation + cache| B
  B -->|rAF + currentTime| D[overlay div<br/>bottom 17vh]
```

- Cue sources, in order: subtitle file from the `/playback/v4/.../play` response (Crunchyroll's subtitle endpoint), `video.textTracks`, `<track src>`, then DOM text.
- The subtitle file is fetched from the page's own network (cookies + signature stay valid). Video/DRM is never touched.
- Text can be captured in a different frame from the video → relayed through the service worker and broadcast to all frames in the tab.
- VTT and ASS files are supported; styling tags are stripped, timing is preserved.
- Translations are cached per string in `chrome.storage.local` (max 3000 entries), so rewatches are instant.

## Debugging a missing overlay

Hover the toolbar icon → tooltip shows the last status.

- `video terdeteksi`, `net:812`, `menerjemah 60/812`, `error: …`.
- `diag` (`src:` / `cue:` / `track:` / `que:`) also appears in the console with the `[subx]` prefix.

## Known limits

- In-band DASH subtitles (delivered as video segments, not fetch) cannot be captured; the DOM path is the fallback.
- The API key is stored in `src/config.json` (local) and/or `chrome.storage.local`; both are per Chrome profile.
- Playback JSON must go through `fetch`/XHR in the same frame as the page (not a Web Worker). If it is not captured, the DOM path is the fallback.
- Batches are translated sequentially: about 14 calls for a 22-minute episode. The overlay activates progressively during translation.
- `src/hook.js` is temporarily injected into all frames; if the player moves to another iframe, the overlay follows the frame that has the `<video>`.

## Icon

`icons/icon.svg` is the source; PNGs 16/32/48/128 are committed. Regenerate:

```sh
cd icons && for s in 16 32 48 128; do magick -background none -density 384 icon.svg -resize ${s}x${s} icon${s}.png; done
```

## Parser test

```sh
node test/parse.test.mjs
```
