// MAIN world: tangkap respons subtitle (cookie + CORS milik page), kirim teks ke content script.
// Tidak menyentuh video/DRM — hanya teks subtitle.
(() => {
  'use strict';
  if (window.__subxHook) return;
  window.__subxHook = true;

  // File subtitle: ekstensi, atau path/segmen bertema subtitle, atau content-type teks.
  const SUB_URL = /\.(vtt|ass|ssa|srt|ttml)(\?|#|$)|(?:^|\/)(?:subtitle|captions?|timed?text|texttrack)(?:\/|$|\?)/i;
  const SUB_TYPE = /text\/vtt|ttml|x-subrip|vtt\+xml/i;
  // JSON playback (v3/v4) berisi subtitles + captions: map locale → { url, format }.
  const PLAYBACK = /\/playback\/v\d+\//i;
  // Request yang dibuat Web Worker tidak lewat patch fetch; performance timing masih mencatatnya.
  const RES_WANT = /\/playback\/v\d+\/|subtitle|caption|timed?text|\.(vtt|ass|ssa|srt|ttml)(\?|#|$)/i;

  const post = (msg) => { try { window.postMessage(Object.assign({ __subx: 1 }, msg), '*'); } catch (_) {} };
  const log = (msg) => post({ kind: 'log', msg: msg });
  const origFetch = window.fetch.bind(window);

  function want(url, ctype) {
    return SUB_URL.test(url) || SUB_TYPE.test(ctype) || PLAYBACK.test(url);
  }

  function classify(url, ctype, text) {
    if (SUB_URL.test(url) || SUB_TYPE.test(ctype)) {
      log('sub ' + url.slice(0, 90) + ' ' + text.length + 'b');
      post({ kind: 'sub', url, text });
      return;
    }
    if (PLAYBACK.test(url)) {
      const has = text.includes('"subtitles"') || text.includes('"captions"');
      log('playback ' + (has ? 'ok' : 'tanpa subtitles') + ' ' + text.length + 'b');
      if (has) post({ kind: 'info', url, text });
    }
  }

  window.fetch = function (input, init) {
    const url = typeof input === 'string' ? input : (input && input.url) || '';
    const p = origFetch(input, init);
    try {
      p.then((res) => {
        const ctype = (res.headers.get('content-type') || '').toLowerCase();
        if (!want(url, ctype)) return;
        res.clone().text().then((text) => classify(url, ctype, text)).catch(() => {});
      }).catch(() => {});
    } catch (_) {}
    return p;
  };

  const xOpen = XMLHttpRequest.prototype.open;
  const xSend = XMLHttpRequest.prototype.send;
  XMLHttpRequest.prototype.open = function (method, url) {
    this.__subxUrl = String(url || '');
    return xOpen.apply(this, arguments);
  };
  XMLHttpRequest.prototype.send = function () {
    const url = this.__subxUrl || '';
    this.addEventListener('load', () => {
      try {
        const body = typeof this.responseText === 'string' ? this.responseText : '';
        if (!body) return;
        classify(url, (this.getResponseHeader('content-type') || '').toLowerCase(), body);
      } catch (_) {}
    });
    return xSend.apply(this, arguments);
  };

  // Permintaan fetch dari content script (isolated world) agar memakai cookie page.
  // Kalau ditolak CORS, content script meneruskannya lewat service worker.
  window.addEventListener('message', (e) => {
    if (e.source !== window || !e.data || e.data.__subxCmd !== 'fetch') return;
    const url = e.data.url;
    if (!url) return;
    origFetch(url, { credentials: 'include' })
      .then((res) => {
        if (!res.ok) throw new Error('HTTP ' + res.status);
        return res.text();
      })
      .then((text) => {
        log('fetch ok ' + url.slice(0, 90) + ' ' + text.length + 'b');
        post({ kind: 'sub', url, text });
      })
      .catch((err) => {
        log('fetch gagal ' + url.slice(0, 90) + ' — ' + String(err.message || err));
        post({ kind: 'fetched', url, failed: true });
      });
  });

  // --- resource timing: menangkap URL dari worker / service worker ----------

  const seenRes = new Set();
  setInterval(() => {
    let entries;
    try { entries = performance.getEntriesByType('resource'); } catch (_) { return; }
    for (const e of entries) {
      const u = e.name;
      if (!u || seenRes.has(u) || !RES_WANT.test(u)) continue;
      seenRes.add(u);
      if (seenRes.size > 400) seenRes.clear();
      post({ kind: 'res', url: u });
    }
  }, 3000);

  log('hook siap ' + location.host);
})();