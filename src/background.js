// Service worker: panggil API OpenAI-compatible, cache per string, relay antar frame.
// Listener dipasang synchronous di top-level supaya toggle ikon tetap jalan
// walau src/config.js belum ada / gagal di-import.
const FALLBACK = { enabled: true, provider: '', model: '', apiUrl: '', apiKey: '', header: '{}' };
const CACHE_KEY = 'tcache';
const CACHE_MAX = 3000;
const DBG_PREFIX = 'dbg:';

let config = null;
let configError = '';

async function loadConfig(force) {
  if (config && !force) return config;
  try {
    const res = await fetch(chrome.runtime.getURL('src/config.json'), { cache: 'no-store' });
    if (!res.ok) throw new Error('HTTP ' + res.status);
    config = Object.assign({}, FALLBACK, await res.json());
    configError = '';
  } catch (e) {
    config = FALLBACK;
    configError = String(e.message || e);
    console.warn('config.json gagal dimuat:', configError);
  }
  return config;
}

async function cfg() {
  const d = await loadConfig();
  const r = await chrome.storage.local.get({ enabled: d.enabled !== false });
  return Object.assign({}, d, { enabled: r.enabled !== false });
}

// --- ikon toolbar = toggle ------------------------------------------------

async function syncAction() {
  try {
    const r = await chrome.storage.local.get({ enabled: true, lastStatus: '' });
    const on = r.enabled !== false;
    await chrome.action.setBadgeText({ text: on ? 'ID' : '' });
    await chrome.action.setBadgeBackgroundColor({ color: '#6D28D9' });
    await chrome.action.setTitle({
      title: 'Crunchyroll Subtitle: ' + (on ? 'active' : 'inactive') +
        (r.lastStatus ? ' · ' + r.lastStatus : '') +
        '\nClick = ' + (on ? 'disable' : 'enable') + ' · right-click = debug',
    });
  } catch (e) {
    console.warn('syncAction failed', e);
  }
}

async function setEnabled(on) {
  const next = !!on;
  await chrome.storage.local.set({ enabled: next, lastToggle: new Date().toLocaleTimeString() + ' → ' + (next ? 'on' : 'off') });
  await syncAction();
  return next;
}

async function reloadCrTabs() {
  try {
    const tabs = await chrome.tabs.query({ url: 'https://*.crunchyroll.com/*' });
    for (const t of tabs) chrome.tabs.reload(t.id);
    return tabs.length;
  } catch (_) { return 0; }
}

async function toggle() {
  const r = await chrome.storage.local.get({ enabled: true });
  const next = await setEnabled(r.enabled === false);
  if (next) reloadCrTabs();
}

chrome.action.onClicked.addListener(toggle);

chrome.storage.onChanged.addListener((ch, area) => {
  if (area === 'local' && (ch.enabled || ch.lastStatus)) syncAction();
});

function setupMenus() {
  chrome.contextMenus.removeAll(() => {
    chrome.contextMenus.create(
      { id: 'subx-debug', title: 'Crunchyroll Subtitle: Debug', contexts: ['action'] },
      () => void chrome.runtime.lastError,
    );
  });
}

chrome.runtime.onInstalled.addListener(() => {
  setupMenus();
  syncAction();
});

chrome.runtime.onStartup.addListener(syncAction);

chrome.contextMenus.onClicked.addListener((info) => {
  if (info.menuItemId === 'subx-debug') chrome.tabs.create({ url: chrome.runtime.getURL('src/debug.html') });
});

// Reload unpacked extension tanpa naik versi tidak selalu memicu onInstalled.
setupMenus();

// --- relay subtitle antar frame -------------------------------------------

const relayed = new Map();

function relay(tabId, text, url, manual) {
  const k = tabId + '|' + url;
  if (!manual && relayed.has(k)) return;
  relayed.set(k, Date.now());
  if (relayed.size > 200) relayed.delete(relayed.keys().next().value);
  return chrome.tabs.sendMessage(tabId, { type: 'subText', text: text, url: url, manual: !!manual });
}

// --- API terjemah ---------------------------------------------------------

function endpoint(base) {
  const b = String(base || '').replace(/\/+$/, '');
  return /\/chat\/completions$/.test(b) ? b : b + '/chat/completions';
}

function headers(c) {
  const h = new Headers();
  h.set('Content-Type', 'application/json');
  try {
    const extra = JSON.parse(c.header || '{}');
    for (const k of Object.keys(extra)) {
      try { h.set(k, String(extra[k])); } catch (_) {} // header terlarang (mis. User-Agent) diabaikan
    }
  } catch (_) {}
  if (c.apiKey && !h.has('Authorization')) h.set('Authorization', 'Bearer ' + c.apiKey);
  return h;
}

function extractArray(s) {
  const a = s.indexOf('['), b = s.lastIndexOf(']');
  if (a < 0 || b <= a) return null;
  try { return JSON.parse(s.slice(a, b + 1)); } catch (_) { return null; }
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function callLLMOnce(c, batch) {
  if (!c.model || !c.apiUrl) throw new Error('empty config — run npm run build');
  const body = {
    model: c.model,
    temperature: 0.2,
    messages: [
      {
        role: 'system',
        content: 'Translate each string to natural casual Indonesian for subtitles. ' +
          'The source may be English, Japanese, or any other language: every string must come back in Indonesian. ' +
          'Keep character names, honorifics, numbers and \\n line breaks. ' +
          'Never copy the source unchanged and never answer in English or Japanese; ' +
          'an English source line must be rewritten in Indonesian, not echoed. ' +
          'Return ONLY a JSON array of ' + batch.length + ' strings, same order, no commentary.',
      },
      { role: 'user', content: JSON.stringify(batch) },
    ],
  };
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), 120000);
  try {
    const res = await fetch(endpoint(c.apiUrl), {
      method: 'POST',
      headers: headers(c),
      body: JSON.stringify(body),
      signal: ctrl.signal,
    });
    const txt = await res.text();
    if (!res.ok) throw new Error(res.status + ': ' + txt.slice(0, 200));
    let content = '';
    try { content = JSON.parse(txt).choices[0].message.content || ''; }
    catch (_) { throw new Error('response is not JSON: ' + txt.slice(0, 120)); }
    const arr = extractArray(content);
    if (!Array.isArray(arr) || arr.length !== batch.length) {
      throw new Error('wrong string count (' + (arr ? arr.length : 'null') + '/' + batch.length + ')');
    }
    return arr.map((x) => (typeof x === 'string' ? x : String(x == null ? '' : x)));
  } finally {
    clearTimeout(timer);
  }
}

// Rate limit / 5xx / jaringan diulang dengan jeda; error isi batch tidak diulang
// karena translateBatch sudah memecahnya menjadi batch lebih kecil.
function retryable(msg) {
  if (/^(empty config|wrong string count)/.test(msg)) return false;
  const m = /^(\d{3}):/.exec(msg);
  if (m) return m[1] === '429' || m[1][0] === '5';
  return true;
}

async function callLLM(c, batch) {
  for (let i = 0; ; i++) {
    try { return await callLLMOnce(c, batch); }
    catch (e) {
      const msg = String((e && e.message) || e);
      if (i >= 2 || !retryable(msg)) throw e;
      await sleep(1000 * (i + 1));
    }
  }
}

// Cache terjemahan dipisah per judul episode di URL. Judul berubah → entri
// episode lama dibuang supaya kalimat yang sama tidak memakai hasil lama.
const CACHE_SCOPE_KEY = 'tcacheScope';
const SCOPE_SEP = '\u0000';
let cacheScope;

function pageKey(tabUrl) {
  if (!tabUrl) return null;
  try {
    const u = new URL(tabUrl);
    if (!/(^|\.)crunchyroll\.com$/i.test(u.hostname)) return null;
    return u.pathname;
  } catch (_) { return null; }
}

const cacheId = (scope, s) => (scope == null ? s : scope + SCOPE_SEP + s);

async function useScope(scope) {
  if (scope == null) return;
  if (cacheScope === undefined) {
    const r = await chrome.storage.local.get({ [CACHE_SCOPE_KEY]: '' });
    cacheScope = r[CACHE_SCOPE_KEY] || '';
  }
  if (cacheScope === scope) return;
  cacheScope = scope;
  const cache = await getCache();
  for (const k of Object.keys(cache)) {
    const i = k.indexOf(SCOPE_SEP);
    if (i < 0 || k.slice(0, i) !== scope) delete cache[k];
  }
  await saveCache(cache);
  await chrome.storage.local.set({ [CACHE_SCOPE_KEY]: scope });
}

async function getCache() {
  const r = await chrome.storage.local.get(CACHE_KEY);
  return r[CACHE_KEY] || {};
}

async function saveCache(cache) {
  const keys = Object.keys(cache);
  if (keys.length > CACHE_MAX) {
    for (const k of keys.slice(0, keys.length - CACHE_MAX)) delete cache[k];
  }
  await chrome.storage.local.set({ [CACHE_KEY]: cache });
}

const JP_RE = /[\u3040-\u30ff\u3400-\u9fff]/;
const ID_RE = /\b(yang|dan|tidak|kamu|aku|dengan|untuk|ini|itu|adalah|akan|sudah|bisa|dari|mereka|kita|juga|saja|apa|kenapa|bagaimana)\b/gi;
const EN_RE = /\b(the|you|your|and|is|are|to|of|that|it|this|what|do|not|have|with|for|my|we|he|she)\b/gi;

// Tebakan kasar bahasa hasil. Untuk banyak cue sekaligus cukup andal; satu cue
// pendek bisa '?', jadi contoh teks tetap dicatat.
function langOf(text) {
  const s = String(text || '');
  const id = (s.match(ID_RE) || []).length;
  const en = (s.match(EN_RE) || []).length;
  if (id >= 2 && id > en) return 'ID';
  return en > id ? 'EN' : '?';
}

const oneLine = (s) => String(s == null ? '' : s).replace(/\s+/g, ' ').trim().slice(0, 40);

// Hasil dianggap belum diterjemah kalau kosong, sama persis dengan sumber,
// masih kana/kanji, atau (untuk sumber non-Jepang, mis. SRT resmi Inggris)
// masih terlihat Inggris. Cache lama yang berisi teks seperti itu ditolak.
function untranslated(src, outTxt) {
  if (typeof outTxt !== 'string' || !outTxt.trim()) return true;
  const s = String(src);
  if (outTxt.trim() === s.trim()) return true;
  if (JP_RE.test(s)) return JP_RE.test(outTxt);
  return langOf(outTxt) === 'EN';
}

// Satu string gagal tidak boleh membatalkan seluruh batch: slot yang tetap
// belum diterjemah dikembalikan sebagai string kosong (tidak dicache).
// depth membatasi percobaan ulang agar model yang terus mengembalikan teks
// sumber tidak membuat rekursi tanpa akhir.
async function translateBatch(c, batch, depth) {
  depth = depth || 0;
  if (batch.length === 1) {
    let got = await callLLM(c, batch).catch(() => null);
    if (!got || untranslated(batch[0], got[0])) got = await callLLM(c, batch).catch(() => null);
    if (!got || untranslated(batch[0], got[0])) return [''];
    return got;
  }
  let got = null;
  try { got = await callLLM(c, batch); }
  catch (e) {
    if (!/^wrong string count/.test(String((e && e.message) || e))) throw e;
  }
  if (!got) {
    const mid = Math.ceil(batch.length / 2);
    return (await translateBatch(c, batch.slice(0, mid), depth))
      .concat(await translateBatch(c, batch.slice(mid), depth));
  }
  const bad = [];
  got.forEach((x, j) => { if (untranslated(batch[j], x)) bad.push(j); });
  if (!bad.length) return got;
  if (depth >= 1) {
    bad.forEach((j) => { got[j] = ''; });
    return got;
  }
  const fixed = await translateBatch(c, bad.map((j) => batch[j]), depth + 1);
  bad.forEach((j, k) => { got[j] = fixed[k]; });
  return got;
}

// --- log hasil terjemah ---------------------------------------------------
// Service worker console sulit dibuka saat menonton, jadi baris log juga ditulis
// ke storage; halaman debug menampilkan semua key dbg:*.

const BG_DBG_KEY = 'dbg:bg';
const bgLines = [];
function bgLog(msg) {
  const line = new Date().toLocaleTimeString() + ' ' + msg;
  bgLines.push(line);
  if (bgLines.length > 60) bgLines.shift();
  try { chrome.storage.local.set({ [BG_DBG_KEY]: { href: 'service worker (translate)', lines: bgLines } }); } catch (_) {}
  try { console.log('[subx-bg]', msg); } catch (_) {}
}

function logResult(kind, strings, out) {
  let empty = 0, echo = 0;
  const bad = [];
  strings.forEach((s, i) => {
    const t = out[i] || '';
    if (!t) {
      empty++;
      if (bad.length < 2) bad.push('EMPTY ' + oneLine(s));
    } else if (t.trim() === s.trim()) {
      echo++;
      if (bad.length < 2) bad.push('ECHO ' + oneLine(s));
    }
  });
  bgLog(kind + ' ' + out.length + ' strings: ok ' + (out.length - empty) +
    ', empty ' + empty + ', echo ' + echo +
    ', lang ' + langOf(out.join(' ')) + ', src ' + langOf(strings.join(' ')) +
    ' | ' + oneLine(strings[0]) + ' → ' + oneLine(out[0]) +
    (bad.length ? ' || ' + bad.join(' ; ') : ''));
}

// Cache ditulis oleh beberapa permintaan sekaligus (cue aktif + batch). Gabung
// di dalam lock supaya hasil satu permintaan tidak menghapus hasil yang lain.
let cacheChain = Promise.resolve();
function saveMerged(pairs) {
  const run = async () => {
    if (!pairs.length) return;
    const cache = await getCache();
    for (const [s, t] of pairs) cache[s] = t;
    await saveCache(cache);
  };
  const p = cacheChain.then(run, run);
  cacheChain = p.catch(() => {});
  return p;
}

// Satu episode ~14 batch. Pecah per 20 string dan kerjakan 3 grup sekaligus
// supaya total waktu tunggu turun, tanpa mengubah urutan hasil.
const GROUP = 20;
const PARALLEL = 3;

async function translateMiss(c, sources) {
  const out = new Array(sources.length);
  const jobs = [];
  for (let i = 0; i < sources.length; i += GROUP) jobs.push({ at: i, src: sources.slice(i, i + GROUP) });
  let next = 0;
  async function worker() {
    while (next < jobs.length) {
      const job = jobs[next++];
      let got;
      try { got = await translateBatch(c, job.src); }
      catch (e) {
        bgLog('group failed (' + job.src.length + '): ' + String((e && e.message) || e).slice(0, 120));
        got = job.src.map(() => '');
      }
      for (let k = 0; k < job.src.length; k++) out[job.at + k] = got[k] || '';
    }
  }
  await Promise.all(Array.from({ length: Math.min(PARALLEL, jobs.length) }, worker));
  return out;
}

async function translate(strings, scope) {
  const c = await cfg();
  await useScope(scope);
  const cache = await getCache();
  const out = new Array(strings.length);
  const miss = [];
  strings.forEach((s, i) => {
    const hit = cache[cacheId(scope, s)];
    if (typeof hit === 'string' && hit && !untranslated(s, hit)) out[i] = hit;
    else miss.push(i);
  });
  if (!miss.length) {
    logResult('cache', strings, out);
    return out;
  }

  const got = await translateMiss(c, miss.map((i) => strings[i]));
  const pairs = [];
  miss.forEach((i, j) => {
    out[i] = got[j] || '';
    if (got[j]) pairs.push([cacheId(scope, strings[i]), got[j]]);
  });
  await saveMerged(pairs);
  logResult('translate', strings, out);
  return out;
}

// --- pesan ----------------------------------------------------------------

chrome.runtime.onMessage.addListener((msg, sender, reply) => {
  if (!msg || typeof msg.type !== 'string') return;
  const tabId = sender && sender.tab && sender.tab.id;

  if (msg.type === 'subText') {
    if (tabId != null) relay(tabId, msg.text, msg.url).catch(() => {});
    reply({ ok: true });
    return;
  }
  if (msg.type === 'fetchText') {
    if (tabId == null || !msg.url) { reply({ ok: false, err: 'no tab/url' }); return; }
    // Fallback saat fetch di page kena CORS: SW punya host permission.
    fetch(msg.url, { credentials: 'include' })
      .then((r) => (r.ok ? r.text() : Promise.reject(new Error('HTTP ' + r.status))))
      .then((text) => { relay(tabId, text, msg.url).catch(() => {}); reply({ ok: true }); })
      .catch((e) => reply({ ok: false, err: String(e.message || e) }));
    return true;
  }
  if (msg.type === 'state') {
    cfg().then((c) => {
      reply({
        ok: true,
        enabled: c.enabled,
        model: c.model,
        apiUrl: c.apiUrl,
        provider: c.provider,
        hasKey: !!c.apiKey,
        configError: configError,
      });
    }, (e) => reply({ ok: false, err: String(e) }));
    return true;
  }
  if (msg.type === 'reloadConfig') {
    loadConfig(true).then((c) => reply({ ok: true, model: c.model, configError: configError }),
      (e) => reply({ ok: false, err: String(e) }));
    return true;
  }
  if (msg.type === 'reloadTabs') {
    reloadCrTabs().then((count) => reply({ ok: true, count }), (e) => reply({ ok: false, err: String(e) }));
    return true;
  }
  if (msg.type === 'reloadTab') {
    if (tabId != null) chrome.tabs.reload(tabId);
    reply({ ok: true });
    return;
  }
  if (msg.type === 'retranslate') {
    const target = msg.tabId != null ? msg.tabId : tabId;
    if (target == null) { reply({ ok: false, err: 'video tab not found' }); return; }
    chrome.tabs.sendMessage(target, { type: 'retranslate' }).then(
      (r) => reply(r || { ok: false, err: 'no video frame answered' }),
      (e) => reply({ ok: false, err: String(e.message || e) }),
    );
    return true;
  }
  if (msg.type === 'toggle' || msg.type === 'setEnabled') {
    const want = msg.type === 'setEnabled' ? !!msg.value : null;
    chrome.storage.local.get({ enabled: true }).then(
      (r) => setEnabled(want == null ? r.enabled === false : want).then((v) => reply({ ok: true, enabled: v })),
      (e) => reply({ ok: false, err: String(e) }),
    );
    return true;
  }
  if (msg.type === 'test') {
    translate(['Hello, welcome back!', 'See you next episode.']).then(
      (out) => reply({ ok: true, out }),
      (e) => reply({ ok: false, err: String(e.message || e) }),
    );
    return true;
  }
  if (msg.type === 'translate') {
    if (!Array.isArray(msg.strings) || !msg.strings.length) { reply({ ok: true, out: [] }); return; }
    translate(msg.strings, pageKey(sender && sender.tab && sender.tab.url)).then(
      (out) => reply({ ok: true, out }),
      (e) => reply({ ok: false, err: String(e.message || e) }),
    );
    return true;
  }
  if (msg.type === 'loadSubUrl') {
    const target = msg.tabId != null ? msg.tabId : tabId;
    if (target == null || !msg.url) { reply({ ok: false, err: 'video tab not found' }); return; }
    const url = String(msg.url);
    fetch(url, { credentials: 'include' })
      .then((r) => {
        if (!r.ok) return Promise.reject(new Error('HTTP ' + r.status));
        const ct = (r.headers.get('content-type') || '').toLowerCase();
        return r.text().then((text) => ({ text, ct }));
      })
      .then(({ text, ct }) => {
        if (/text\/html|xhtml/.test(ct)) {
          return reply({ ok: false, err: 'URL is a web page, not a subtitle file — use the .srt/.ass download link' });
        }
        return relay(target, text, url, true).then(
          () => reply({ ok: true, bytes: text.length }),
          (e) => reply({ ok: false, bytes: text.length, err: 'content script did not receive: ' + String(e.message || e) }),
        );
      })
      .catch((e) => reply({ ok: false, err: String(e.message || e) }));
    return true;
  }
  if (msg.type === 'clearDebug') {
    (chrome.storage.local.getKeys ? chrome.storage.local.getKeys() : chrome.storage.local.get(null).then(Object.keys))
      .then((keys) => chrome.storage.local.remove(keys.filter((k) => k.indexOf(DBG_PREFIX) === 0)))
      .then(() => reply({ ok: true }), (e) => reply({ ok: false, err: String(e) }));
    return true;
  }
});

syncAction();
