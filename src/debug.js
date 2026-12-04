const $ = (s) => document.querySelector(s);
const stateEl = $('#state');
const framesEl = $('#frames');
const msgEl = $('#msg');

function say(text, cls) {
  msgEl.textContent = text;
  msgEl.className = cls || '';
}

async function send(msg) {
  try { return await chrome.runtime.sendMessage(msg); }
  catch (e) { return { ok: false, err: String(e.message || e) }; }
}

async function crTabs() {
  try { return await chrome.tabs.query({ url: 'https://*.crunchyroll.com/*' }); }
  catch (_) { return []; }
}

async function loadState() {
  const r = await send({ type: 'state' });
  const s = await chrome.storage.local.get({ lastStatus: '—', diag: '—', enabled: null, lastToggle: '—', lastConfigError: '', subOff: null });
  if (!r || !r.ok) { stateEl.textContent = 'config unreadable: ' + ((r && r.err) || '?'); return; }
  let host = r.apiUrl || '-';
  try { host = new URL(r.apiUrl).host; } catch (_) {}
  stateEl.textContent =
    'enabled=' + (r.enabled ? 'yes' : 'NO') +
    ' (storage=' + String(s.enabled) + ', last toggle ' + s.lastToggle + ')' +
    '\nmodel=' + (r.model || 'EMPTY') +
    ' · host=' + host +
    ' · key=' + (r.hasKey ? 'present' : 'EMPTY') +
    ' · offset=' + (s.subOff ? (s.subOff.ms / 1000).toFixed(1) + 's ' + String(s.subOff.href).replace(/^https?:\/\/[^/]+/, '') : '0s') +
    (r.configError ? '\nCONFIG ERROR: ' + r.configError : '') +
    '\nstatus=' + s.lastStatus +
    '\ndiag=' + s.diag;
}

$('#reloadTabs').addEventListener('click', async () => {
  const r = await send({ type: 'reloadTabs' });
  say(r && r.ok ? 'reloaded ' + r.count + ' tab(s)' : 'failed: ' + ((r && r.err) || '?'), r && r.ok ? 'ok' : 'err');
});

$('#retry').addEventListener('click', async () => {
  const tabs = await crTabs();
  const tabId = tabs.length ? tabs[0].id : undefined;
  if (tabId == null) return say('Crunchyroll tab not found', 'err');
  const r = await send({ type: 'retranslate', tabId });
  say(r && r.ok ? 'retranslate: ' + r.pending + ' cue(s) pending' : 'failed: ' + ((r && r.err) || '?'),
    r && r.ok ? 'ok' : 'err');
  await loadFrames();
});

$('#reloadCfg').addEventListener('click', async () => {
  const r = await send({ type: 'reloadConfig' });
  say(r && r.ok ? 'config: ' + (r.model || 'EMPTY') + (r.configError ? ' · ' + r.configError : '') : 'failed',
    r && r.ok && !r.configError ? 'ok' : 'err');
  await loadState();
});

async function loadFrames() {
  const all = await chrome.storage.local.get(null);
  const keys = Object.keys(all).filter((k) => k.indexOf('dbg:') === 0);
  const frames = keys.map((k) => all[k]).filter((f) => f && f.lines);
  if (!frames.length) { framesEl.textContent = 'no logs yet — open an episode and play'; return; }
  frames.sort((a, b) => (a.href || '').localeCompare(b.href || ''));
  framesEl.textContent = '';
  for (const f of frames) {
    const wrap = document.createElement('div');
    wrap.className = 'frame';
    const href = document.createElement('div');
    href.className = 'href';
    href.textContent = f.href || '(no href)';
    const pre = document.createElement('pre');
    pre.textContent = f.lines.join('\n');
    wrap.append(href, pre);
    framesEl.appendChild(wrap);
  }
}

async function refresh() {
  await loadState();
  await loadFrames();
}

$('#refresh').addEventListener('click', refresh);

async function setOn(value) {
  const r = await send({ type: 'setEnabled', value });
  if (!r || !r.ok) return say('failed: ' + ((r && r.err) || '?'), 'err');
  say('enabled=' + r.enabled, r.enabled ? 'ok' : 'err');
  await loadState();
}

$('#on').addEventListener('click', () => setOn(true));
$('#off').addEventListener('click', () => setOn(false));

$('#test').addEventListener('click', async () => {
  say('testing…');
  const r = await send({ type: 'test' });
  if (!r || !r.ok) return say('failed: ' + ((r && r.err) || '?'), 'err');
  say(r.out.join(' | '), 'ok');
});

$('#clear').addEventListener('click', async () => {
  const r = await send({ type: 'clearDebug' });
  say(r && r.ok ? 'log cleared' : 'clear failed', r && r.ok ? 'ok' : 'err');
  await loadFrames();
});

$('#load').addEventListener('click', async () => {
  const url = $('#url').value.trim();
  if (!url) return say('URL is empty', 'err');
  const tabs = await crTabs();
  const tabId = tabs.length ? tabs[0].id : undefined;
  if (tabId == null) return say('Crunchyroll tab not found', 'err');
  say('loading…');
  const r = await send({ type: 'loadSubUrl', url, tabId });
  say(r && r.ok ? 'loaded ' + r.bytes + ' bytes — translating, video will reload' : 'failed: ' + ((r && r.err) || '?'), r && r.ok ? 'ok' : 'err');
  await loadFrames();
});

refresh();
setInterval(() => { if (!document.hidden) refresh(); }, 2000);