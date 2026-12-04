const $ = (s) => document.querySelector(s);
const isCr = (t) => {
  try { return /(^|\.)crunchyroll\.com$/i.test(new URL(t.url).hostname); } catch (_) { return false; }
};
const send = (msg) => chrome.runtime.sendMessage(msg).catch((e) => ({ ok: false, err: String(e.message || e) }));
const say = (text, cls) => { $('#msg').textContent = text; $('#msg').className = cls || 'muted'; };

let tab = null;
let off = null; // offset live dari frame video, null = belum diketahui

async function findTab() {
  const [cur] = await chrome.tabs.query({ active: true, currentWindow: true });
  if (cur && isCr(cur)) return cur;
  const list = await chrome.tabs.query({ url: 'https://*.crunchyroll.com/*' });
  return list[0] || null;
}

async function readOff() {
  if (!tab) return null;
  try {
    const r = await chrome.tabs.sendMessage(tab.id, { type: 'offset' });
    if (r && r.ok) return r.ms || 0;
  } catch (_) { }
  return null;
}

function showOff(ms) {
  $('#off').textContent = ms == null ? '—' : (ms / 1000).toFixed(1) + ' s';
}

async function applyOff(ms) {
  if (!tab) return say('Buka episode Crunchyroll dulu', 'err');
  const v = Math.max(-30000, Math.min(30000, Math.round(ms / 100) * 100));
  try {
    const r = await chrome.tabs.sendMessage(tab.id, { type: 'offset', ms: v });
    if (!r || !r.ok) throw new Error('no video frame');
    off = r.ms || 0;
    showOff(off);
    say('offset ' + (off / 1000).toFixed(1) + ' s', 'ok');
  } catch (_) {
    say('Video belum terdeteksi — play episode dulu', 'err');
  }
}

async function nudge(d) {
  if (off == null) off = await readOff();
  if (off == null) return say('Video belum terdeteksi — play episode dulu', 'err');
  await applyOff(off + d);
}

async function refresh() {
  const r = await send({ type: 'state' });
  const s = await chrome.storage.local.get({ lastStatus: '—', manualSub: null });
  const ok = !!(r && r.ok);
  const on = ok && r.enabled;
  const btn = $('#enabled');
  btn.textContent = on ? 'Aktif — klik untuk matikan' : 'Mati — klik untuk aktifkan';
  btn.className = on ? 'on' : '';
  $('#status').textContent = (r && r.configError ? 'config: ' + r.configError + '\n' : '') +
    (ok && !r.hasKey ? 'API key kosong\n' : '') + s.lastStatus;

  tab = await findTab();
  if (tab && s.manualSub && s.manualSub.href === tab.url && !$('#url').value) {
    $('#url').value = s.manualSub.url;
  }
  if (!tab) say('Buka episode Crunchyroll dulu', 'err');
  off = await readOff();
  showOff(off);
}

$('#enabled').addEventListener('click', async () => {
  const r = await send({ type: 'toggle' });
  if (!r || !r.ok) return say('toggle gagal: ' + ((r && r.err) || '?'), 'err');
  tab = await findTab();
  await refresh();
  say(r.enabled ? 'aktif' : 'mati', 'ok');
});

$('#load').addEventListener('click', async () => {
  const url = $('#url').value.trim();
  if (!url) return say('URL kosong', 'err');
  if (!tab) return say('Tab Crunchyroll tidak ditemukan', 'err');
  say('memuat…');
  const r = await send({ type: 'loadSubUrl', url, tabId: tab.id });
  say(r && r.ok
    ? 'dimuat ' + r.bytes + ' byte — menerjemah, tab akan reload'
    : 'gagal: ' + ((r && r.err) || '?'),
    r && r.ok ? 'ok' : 'err');
});

$('#offMinus').addEventListener('click', () => nudge(-100));
$('#offPlus').addEventListener('click', () => nudge(100));
$('#offReset').addEventListener('click', () => applyOff(0));

$('#debug').addEventListener('click', () => {
  chrome.tabs.create({ url: chrome.runtime.getURL('src/debug.html') });
});

refresh();
