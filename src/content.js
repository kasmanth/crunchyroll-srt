// ISOLATED world: kumpulkan cue dari beberapa sumber, terjemah via service worker, render overlay.
// Sumber: (1) file subtitle yang di-fetch page, (2) video.textTracks, (3) <track src>.
(() => {
  'use strict';
  if (window.__subx) return;
  window.__subx = true;

  const P = globalThis.SubxParse;
  const MAX_POS = 2147483647;
  const CHUNK = 60;
  const SCAN_MS = 800;

  const S = { cues: null, overlay: null, video: null, text: '', enabled: true, src: '', lastScan: 0 };
  const seenUrls = new Set();   // url yang sudah diterjemah
  const tried = new Set();      // url yang sudah diminta fetch (hindari permintaan berulang)
  const seenCue = new Set();
  const queue = [];
  const dom = { el: null, text: '', seq: 0, shownAt: 0, idLogged: false };
  let pendingFile = null; // teks subtitle yang datang sebelum <video> ada

  const log = (...a) => { try { console.log('[subx]', ...a); } catch (_) {} };
  const status = (m) => { try { chrome.storage.local.set({ lastStatus: m }); } catch (_) {} };
  const diag = (m) => { try { chrome.storage.local.set({ diag: m }); } catch (_) {} };

  // Log per frame ke storage, dibaca halaman debug (klik kanan ikon → debug).
  const DBG_KEY = 'dbg:' + Math.random().toString(36).slice(2, 8);
  const dbgLines = [];
  function dbgLine(msg) {
    const t = new Date().toLocaleTimeString();
    dbgLines.push(t + ' ' + msg);
    if (dbgLines.length > 40) dbgLines.shift();
    try { chrome.storage.local.set({ [DBG_KEY]: { href: location.href, lines: dbgLines } }); } catch (_) {}
  }
  const shortUrl = (u) => String(u || '').replace(/^https?:\/\/[^/]+/, '').slice(0, 110);

  function send(msg) {
    return new Promise((resolve) => {
      try {
        chrome.runtime.sendMessage(msg, (r) => {
          if (chrome.runtime.lastError) resolve({ ok: false, err: chrome.runtime.lastError.message });
          else resolve(r || { ok: false, err: 'no response' });
        });
      } catch (e) { resolve({ ok: false, err: String(e) }); }
    });
  }

  // --- overlay -------------------------------------------------------------

  function ensureOverlay() {
    const host = document.fullscreenElement || document.body;
    if (!S.overlay) {
      const wrap = document.createElement('div');
      wrap.id = 'subx-overlay';
      wrap.style.cssText = 'position:fixed;left:0;right:0;top:9vh;z-index:' + MAX_POS +
        ';display:none;justify-content:center;pointer-events:none;padding:0 6vw;';
      const span = document.createElement('span');
      span.style.cssText = 'font:600 clamp(24px,3.2vw,46px)/1.32 system-ui,-apple-system,"Segoe UI",sans-serif;' +
        'color:#fff;text-align:center;white-space:pre-line;max-width:84vw;' +
        'background:rgba(0,0,0,.5);padding:.12em .45em;border-radius:6px;' +
        'text-shadow:0 0 4px #000,0 2px 2px #000;';
      wrap.appendChild(span);
      S.overlay = wrap;
    }
    if (S.overlay.parentElement !== host) host.appendChild(S.overlay);
  }

  function paint(text) {
    if (text === S.text) return;
    S.text = text;
    ensureOverlay();
    S.overlay.firstChild.textContent = text;
    S.overlay.style.display = text ? 'flex' : 'none';
  }

  // Cue tumpang tindih ditampilkan satu saja (yang mulai paling akhir).
  function findCue(t) {
    const a = S.cues;
    let lo = 0, hi = a.length - 1, best = -1;
    while (lo <= hi) {
      const m = (lo + hi) >> 1;
      if (a[m].s <= t) { best = m; lo = m + 1; } else hi = m - 1;
    }
    return best >= 0 && a[best].e > t ? a[best] : null;
  }

  function resetCues() {
    S.cues = null;
    S.src = '';
    S.text = '';
    dom.el = null;
    dom.text = '';
    dom.seq++;
    seenCue.clear();
    queue.length = 0;
    if (S.overlay) { S.overlay.style.display = 'none'; S.overlay.firstChild.textContent = ''; }
  }

  // --- sumber 1: file subtitle utuh dari jaringan --------------------------

  // Teks file bisa tertangkap di frame lain (player/iframe), jadi diteruskan ke SW
  // lalu disiarkan ke semua frame; hanya frame yang punya <video> yang mengolah.
  function onSubText(text, url, fromSW, manual, preload) {
    if (!text || !url) return;
    if (!fromSW) send({ type: 'subText', text: text, url: url });
    if (!S.video) { pendingFile = { text: text, url: url, manual: !!manual, preload: !!preload }; return; }
    if (!S.enabled) return;
    ingestFile(text, url, !!manual, !!preload);
  }

  async function ingestFile(text, url, force, preload) {
    if (!force && (S.src === 'net' || S.src === 'skip')) return;
    if (!force && seenUrls.has(url)) return;
    seenUrls.add(url);
    if (P.isIndonesianUrl(url)) {
      if (force) resetCues();
      S.src = 'skip';
      dbgLine('skip: Crunchyroll subtitle already Indonesian (' + shortUrl(url) + ')');
      status('subtitles already Indonesian — overlay off');
      return;
    }
    const cues = P.parse(text);
    if (!cues.length) { log('empty parse', url); dbgLine('empty parse ' + shortUrl(url)); return; }
    // Cadangan: URL tanpa penanda bahasa, cek isi cue-nya.
    if (P.looksIndonesian(cues.slice(0, 20).map((c) => c.text).join(' '))) {
      if (force) resetCues();
      S.src = 'skip';
      dbgLine('skip: subtitle content is Indonesian');
      status('subtitles already Indonesian — overlay off');
      return;
    }
    log('file subtitle', url, cues.length, 'cue');
    dbgLine('file ' + shortUrl(url) + ' ' + text.length + 'b → ' + cues.length + ' cue');
    if (force) resetCues();
    S.src = 'net';
    S.cues = cues;
    queue.length = 0;
    for (const c of cues) queue.push(c);
    // Cue yang sedang tampil diterjemah duluan supaya overlay tidak kosong
    // selama batch satu file (~1 menit untuk 60 cue) selesai.
    const v = S.video;
    const nowCue = v ? findCue(v.currentTime) : null;
    if (!preload && nowCue && !nowCue.tr) {
      const qi = queue.indexOf(nowCue);
      if (qi >= 0) queue.splice(qi, 1);
      send({ type: 'translate', strings: [nowCue.text] }).then((r) => {
        if (r.ok && r.out[0]) nowCue.tr = r.out[0];
        else if (!r.ok) { status('error: ' + r.err); dbgLine('active cue failed: ' + r.err); }
      });
    }
    diag('net:' + cues.length);
    status('translating ' + cues.length + ' cues');
    if (!preload) return void drain();
    // Manual load: translate the whole file first, then reload so playback
    // starts with Indonesian cues already cached.
    try { await chrome.storage.local.set({ manualSub: { href: location.href, url: url, text: text } }); } catch (_) {}
    const res = await drain();
    if (res.failed) { status('translation failed — not reloading'); return; }
    status('translation done — reloading');
    send({ type: 'reloadTab' });
  }

  const SUB_RE = /\.(vtt|ass|ssa|srt|ttml)(\?|#|$)|(?:^|\/)(?:subtitle|captions?|timed?text|texttrack)(?:\/|$|\?)/i;

  function onRes(url) {
    dbgLine('res ' + shortUrl(url));
    if (SUB_RE.test(url) && !tried.has(url)) {
      tried.add(url);
      window.postMessage({ __subxCmd: 'fetch', url: url }, '*');
    }
  }

  function onInfo(json) {
    let data;
    try { data = JSON.parse(json); }
    catch (err) { dbgLine('info is not JSON: ' + String(err.message || err).slice(0, 60)); return; }
    const url = P.pickSubtitleUrl(data);
    if (!url) {
      const keys = Object.keys(data || {});
      diag('playback without EN subtitles');
      dbgLine('playback keys=' + keys.join(',').slice(0, 80));
      return;
    }
    if (tried.has(url)) return;
    tried.add(url);
    log('playback →', url);
    dbgLine('playback → ' + shortUrl(url));
    window.postMessage({ __subxCmd: 'fetch', url: url }, '*');
  }

  // --- sumber 2 & 3: textTracks milik player -------------------------------

  function ingest(cues) {
    if (!S.cues) S.cues = [];
    let added = 0;
    for (const c of cues) {
      const text = P.clean(c.text || '');
      if (!P.hasLetters(text)) continue;
      const k = (+c.startTime).toFixed(2) + '|' + text;
      if (seenCue.has(k)) continue;
      seenCue.add(k);
      const cue = { s: +c.startTime, e: +c.endTime, text: text, tr: '' };
      S.cues.push(cue);
      queue.push(cue);
      added++;
    }
    if (!added) return;
    S.cues.sort((a, b) => a.s - b.s);
    S.src = 'track';
    drain();
  }

  function scan() {
    const v = S.video;
    if (!v) return;
    const tracks = v.textTracks ? Array.from(v.textTracks) : [];
    const info = tracks.map((t) => (t.language || '?') + '/' + t.kind + '/' + (t.cues ? t.cues.length : 'na')).join(' ');
    if (S.src !== 'dom') {
      diag('src:' + (S.src || '-') + ' cue:' + (S.cues ? S.cues.length : 0) +
        ' track:' + (tracks.length ? info : '0') + ' que:' + queue.length);
    }
    if (S.src === 'net' || S.src === 'skip') return;

    for (const t of tracks) {
      if (t.kind !== 'subtitles' && t.kind !== 'captions') continue;
      if (t.mode === 'showing' && /^id/i.test(t.language || '')) {
        S.src = 'skip';
        dbgLine('skip: Indonesian track active');
        return;
      }
      if (!/^en/i.test(t.language || '')) continue;
      // mode 'disabled' tidak memuat cue; 'hidden' memuat tanpa ikut render.
      if (t.mode === 'disabled') { try { t.mode = 'hidden'; } catch (_) {} }
      let cues = [];
      try { cues = t.cues ? Array.from(t.cues) : []; } catch (_) {}
      if (!cues.length) continue;
      ingest(cues);
      return;
    }

    // Tidak ada cue di textTracks: coba tarik <track src> sendiri.
    for (const el of v.querySelectorAll('track')) {
      const lang = (el.srclang || '').toLowerCase();
      if (lang && lang.indexOf('en') !== 0) continue;
      const src = el.src;
      if (!src || seenUrls.has(src)) continue;
      seenUrls.add(src);
      log('track element →', src);
      window.postMessage({ __subxCmd: 'fetch', url: src }, '*');
    }
  }

  // --- sumber 3: teks subtitle di DOM (player tanpa textTracks) -------------

  // Elemen apa pun yang: teksnya pendek, berada di bagian bawah area video,
  // dan bukan tombol/link. Hasil akhir terlihat di diag (tooltip ikon).
  function consider(el) {
    if (!el || !el.isConnected) return;
    if (S.src === 'skip') return;
    if (S.cues && S.cues.length) return;
    if (S.overlay && (el === S.overlay || S.overlay.contains(el))) return;
    if (el.contains(S.video) || el.closest('button,a,[role="button"]')) return;
    const text = (el.textContent || '').replace(/\s+/g, ' ').trim();
    if (text === dom.text) return;
    if (!text || text.length > 300) return;
    if (!P.hasLetters(text)) return;
    const v = S.video;
    if (!v || v.paused) return;
    const r = v.getBoundingClientRect();
    const b = el.getBoundingClientRect();
    if (!b.width || !b.height || !r.width) return;
    if (b.top < r.top + r.height * 0.5) return;
    if (b.height > r.height * 0.4 || b.width > r.width * 1.2) return;
    const overlap = Math.min(b.right, r.right) - Math.max(b.left, r.left);
    if (overlap < r.width * 0.2) return;
    const fs = parseFloat(getComputedStyle(el).fontSize) || 0;
    if (fs && fs < 13) return;

    // Subtitle Crunchyroll sudah Indonesia → jangan overlay.
    if (P.looksIndonesian(text)) {
      dom.text = text;
      dom.seq++;
      paint('');
      if (!dom.idLogged) {
        dom.idLogged = true;
        S.src = 'skip';
        dbgLine('skip: on-screen subtitle is Indonesian');
        status('subtitles already Indonesian — overlay off');
      }
      return;
    }

    dom.el = el;
    dom.text = text;
    S.src = 'dom';
    dom.seq++;
    const seq = dom.seq;
    diag('dom ' + el.tagName.toLowerCase() + '[' + String(el.className || '').slice(0, 32) + '] ' + text.length + 'ch');
    send({ type: 'translate', strings: [text] }).then((res) => {
      if (seq !== dom.seq) return; // sudah ada teks lebih baru
      if (!res.ok) { status('error: ' + res.err); return; }
      paint(res.out[0] || '');
      dom.shownAt = performance.now();
    });
  }

  const pending = new Set();
  let flushTimer = 0;

  function flush() {
    flushTimer = 0;
    const els = Array.from(pending);
    pending.clear();
    for (const el of els) consider(el);
  }

  function onMutations(muts) {
    if (!S.enabled || S.src === 'net' || S.src === 'track') return;
    for (const m of muts) {
      const el = m.target.nodeType === 3 ? m.target.parentElement : m.target;
      if (!el) continue;
      if (el === dom.el) {
        const t = (el.textContent || '').replace(/\s+/g, ' ').trim();
        if (!t) { dom.text = ''; dom.seq++; paint(''); continue; }
      }
      pending.add(el);
      if (el.children.length && el.children.length <= 4) {
        for (const k of el.children) pending.add(k);
      }
    }
    if (pending.size && !flushTimer) flushTimer = setTimeout(flush, 120);
  }

  new MutationObserver(onMutations).observe(document.documentElement, {
    subtree: true,
    childList: true,
    characterData: true,
  });

  // --- terjemah bertahap ---------------------------------------------------

  let drainPromise = null;

  function drain() {
    if (drainPromise) return drainPromise;
    drainPromise = (async () => {
      let done = 0;
      let failed = 0;
      while (queue.length) {
        const batch = queue.splice(0, CHUNK);
        const uniq = Array.from(new Set(batch.map((c) => c.text)));
        const r = await send({ type: 'translate', strings: uniq });
        if (!r.ok) {
          failed++;
          status('error: ' + r.err);
          log('translate failed', r.err);
          dbgLine('translation FAILED: ' + r.err);
        } else {
          done += batch.length;
          dbgLine('translated ' + done + ' cues');
        }
        const map = new Map();
        if (r.ok) uniq.forEach((s, i) => map.set(s, r.out[i] || ''));
        for (const c of batch) c.tr = map.get(c.text) || c.tr || '';
      }
      dbgLine('translation stopped (queue empty)');
      return { failed };
    })().finally(() => { drainPromise = null; });
    return drainPromise;
  }

  // --- loop ----------------------------------------------------------------

  function tick() {
    requestAnimationFrame(tick);
    let v = null;
    try { v = document.querySelector('video'); } catch (_) {}
    if (v !== S.video) {
      S.video = v;
      resetCues();
      if (v) { status('video detected'); dbgLine('video detected'); }
    }
    if (!v || !S.enabled) return;
    if (pendingFile) { const p = pendingFile; pendingFile = null; ingestFile(p.text, p.url, p.manual, p.preload); }

    const now = performance.now();
    if (now - S.lastScan > SCAN_MS) { S.lastScan = now; scan(); }

    if ((S.src === 'net' || S.src === 'track') && S.cues && S.cues.length) {
      const cue = findCue(v.currentTime);
      paint(cue ? cue.tr || cue.text : '');
    } else if (S.src === 'dom' && (v.paused || now - dom.shownAt > 8000)) {
      paint('');
    }
  }

  // --- boot ----------------------------------------------------------------

  window.addEventListener('message', (e) => {
    if (e.source !== window || !e.data || e.data.__subx !== 1) return;
    const d = e.data;
    try {
      if (d.kind === 'info') onInfo(d.text);
      else if (d.kind === 'sub') onSubText(d.text, d.url, false);
      else if (d.kind === 'log') dbgLine('hook: ' + d.msg);
      else if (d.kind === 'res') onRes(d.url);
      else if (d.kind === 'fetched' && d.failed) send({ type: 'fetchText', url: d.url });
    } catch (err) {
      dbgLine('ERROR ' + String((err && err.message) || err).slice(0, 100));
    }
  });

  try {
    chrome.runtime.onMessage.addListener((m, _sender, reply) => {
      if (!m || m.type !== 'subText') return;
      onSubText(m.text, m.url, true, m.manual, m.manual);
      reply({ ok: true });
    });
  } catch (_) {}

  document.addEventListener('fullscreenchange', () => { if (S.overlay) ensureOverlay(); });

  try {
    chrome.storage.local.get({ enabled: true, manualSub: null }, (r) => {
      S.enabled = r.enabled !== false;
      if (!S.enabled) dbgLine('OFF — click the toolbar icon');
      // Manual subtitle survives the post-translation reload for this page.
      const m = r.manualSub;
      if (m && m.text && m.url && m.href === location.href) {
        pendingFile = { text: m.text, url: m.url, manual: true, preload: false };
      }
    });
    chrome.storage.onChanged.addListener((ch) => {
      if (!ch.enabled) return;
      S.enabled = ch.enabled.newValue !== false;
      if (!S.enabled) resetCues();
    });
  } catch (_) {}

  requestAnimationFrame(tick);
  let ver = '?';
  try { ver = chrome.runtime.getManifest().version; } catch (_) {}
  dbgLine('boot v' + ver + ' ' + location.host + location.pathname.slice(0, 60));
  if (!P) dbgLine('SubxParse TIDAK termuat');
  log('content ready');
})();