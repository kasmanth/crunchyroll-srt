# Crunchyroll Subtitle

Chrome extension (MV3) that translates Crunchyroll subtitles into Indonesian and displays them **above** the original subtitles.

The original stays below (unchanged). The translation is a separate overlay.

## Install

1. `cp .env.example .env`, fill in the key, then run `node scripts/build.mjs` (or `npm run build`).
2. `chrome://extensions` → Developer mode → **Load unpacked** → select this folder.
3. Open a Crunchyroll episode. The translation overlay appears above the original subtitles.

Click the toolbar icon to open the panel: on/off toggle, subtitle sync buttons, last status (`video detected`, `net:812`, `error: …`), and the manual subtitle field. Active: colored icon + `ID` badge. Inactive: gray + no badge.
Clicking the toggle also reloads the Crunchyroll tabs (the subtitle source is re-read on load). Right-click the icon → **Crunchyroll Subtitle: Debug** for per-frame logs.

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
  A[hook.js MAIN world<br/>patch fetch/XHR] -->|playback JSON / subtitle file| B[content.js<br/>parse VTT/SRT/ASS]
  B -->|1,2 relay cross-frame| C[background.js]
  C -->|broadcast to all frames| B
  M[debug page<br/>manual subtitle] -->|manual file| C
  B -->|batch 60 strings| C
  C -->|translation + cache| B
  B -->|rAF + currentTime| D[overlay div<br/>bottom 17vh]
```

- Cue sources, in order: subtitle file from the `/playback/v4/.../play` response (Crunchyroll's subtitle endpoint), `video.textTracks`, `<track src>`, then DOM text.
- The subtitle file is fetched from the page's own network (cookies + signature stay valid). Video/DRM is never touched.
- Text can be captured in a different frame from the video → relayed through the service worker and broadcast to all frames in the tab.
- VTT, SRT, and ASS files are supported; styling tags are stripped, timing is preserved.
- Translations are cached per string, scoped by the episode title in the URL (max 3000 entries), so rewatches are instant while a new episode never reuses another episode's translations.

## Manual subtitle (jimaku.cc)

Use this when automatic capture fails (for example, in-band DASH subtitles):

1. Open [jimaku.cc](https://jimaku.cc/) in a tab, open the anime entry, then right-click the subtitle file link and choose **Copy link address**.
2. In the Crunchyroll episode tab, click the toolbar icon. Paste that direct `…/download/….srt` link into **Manual subtitle** and press **Load**.

The whole file is translated first, then the video tab reloads. The link is stored for that page, so the reloaded page renders Indonesian cues immediately from cache. Use the file link, not the entry page. Any source language is translated to Indonesian; files already in Indonesian are skipped.

If the manual SRT does not line up with the video, fix it live: the panel has **−0.1 s / +0.1 s / Reset** (positive = cues later), and in the video tab `[` shows cues 0.1 s earlier, `]` 0.1 s later, `\` resets to 0. A small toast shows the offset in the page; the panel shows the current value. The value is stored per page, so it survives the post-translation reload, and it applies to any cue source.

## Debugging a missing overlay

Hover the toolbar icon → tooltip shows the last status. For per-frame logs, right-click the icon → **Crunchyroll Subtitle: Debug** (UI is English).

- Status values: `video detected`, `net:812`, `translating 355 cues`, `translation done — reloading`, `error: …`.
- `diag` (`src:` / `cue:` / `track:` / `que:`) appears on the debug page and in the console with the `[subx]` prefix.

## Known limits

- In-band DASH subtitles (delivered as video segments, not fetch) cannot be captured; the DOM path is the fallback.
- The API key is stored in `src/config.json` (local) and/or `chrome.storage.local`; both are per Chrome profile.
- Playback JSON must go through `fetch`/XHR in the same frame as the page (not a Web Worker). If it is not captured, the DOM path is the fallback.
- Batches are translated sequentially: about 14 calls for a 22-minute episode. Automatic playback translates progressively; a manual load waits for the whole file before reloading (roughly 1–2 minutes per 60 cues).
- A manual link only applies to the exact page it was loaded on. An invalid file leaves the existing overlay untouched; if translation fails, the page does not reload.
- `src/hook.js` is temporarily injected into all frames; if the player moves to another iframe, the overlay follows the frame that has the `<video>`.

## Icon

`icons/icon.svg` is the source; PNGs 16/32/48/128 are committed. Regenerate:

```sh
cd icons && for s in 16 32 48 128; do magick -background none -density 384 icon.svg -resize ${s}x${s} icon${s}.png; done
```

## Tests

```sh
npm test
```
