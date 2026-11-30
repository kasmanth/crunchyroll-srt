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

async function callLLM(c, batch) {
  if (!c.model || !c.apiUrl) throw new Error('empty config — run npm run build');
  const body = {
    model: c.model,
    temperature: 0.2,
    messages: [
      {
        role: 'system',
        content: 'Translate each string to natural casual Indonesian for subtitles. ' +
          'The source may be any language. Keep character names, honorifics, numbers and \\n line breaks. ' +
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

async function translate(strings) {
  const c = await cfg();
  const cache = await getCache();
  const out = new Array(strings.length);
  const miss = [];
  strings.forEach((s, i) => {
    const hit = cache[s];
    if (typeof hit === 'string' && hit) out[i] = hit;
    else miss.push(i);
  });
  if (!miss.length) return out;

  const batch = miss.map((i) => strings[i]);
  let got;
  try {
    got = await callLLM(c, batch);
  } catch (e1) {
    try { got = await callLLM(c, batch); }
    catch (e2) { throw new Error(String(e2.message || e2)); }
  }
  miss.forEach((i, j) => {
    out[i] = got[j] || strings[i];
    if (got[j]) cache[strings[i]] = got[j];
  });
  await saveCache(cache);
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
    translate(msg.strings).then(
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
