// node test/retry.test.mjs — SRT resmi Inggris: gagal sekali, lalu dicoba ulang.
import fs from 'node:fs';
import vm from 'node:vm';
import assert from 'node:assert/strict';

const read = (p) => fs.readFileSync(new URL('../' + p, import.meta.url), 'utf8');

function makeEl(tag) {
  const el = {
    tagName: String(tag).toUpperCase(), id: '', style: {}, childNodes: [], parentElement: null, textContent: '',
    appendChild(c) { c.parentElement = el; el.childNodes.push(c); return c; },
    contains() { return false; },
    get firstChild() { return el.childNodes[0] || null; },
  };
  return el;
}

let translateCalls = 0;
let failCalls = 2; // cue aktif + batch pertama balas kosong (Inggris ditolak)
const rtListeners = [];
const video = {
  currentTime: 0.5, paused: false, ended: false, isConnected: true, textTracks: [],
  getBoundingClientRect: () => ({ top: 0, left: 0, right: 800, bottom: 450, width: 800, height: 450 }),
  querySelectorAll: () => [], contains: () => false,
};
const rafQueue = [];
const msgListeners = [];
const body = makeEl('body');
const document = {
  body, fullscreenElement: null, documentElement: makeEl('html'),
  querySelector: (sel) => (sel === 'video' ? video : null),
  createElement: makeEl, addEventListener() {},
};
const storage = {};
const chrome = {
  runtime: {
    sendMessage: (msg, cb) => {
      if (msg.type === 'translate') {
        translateCalls++;
        if (failCalls > 0) { failCalls--; cb({ ok: true, out: msg.strings.map(() => '') }); return; }
        cb({ ok: true, out: msg.strings.map((s) => 'ID:' + s) });
      } else cb({ ok: true });
    },
    onMessage: { addListener: (fn) => rtListeners.push(fn) },
    getManifest: () => ({ version: 'test' }),
  },
  storage: {
    local: {
      get: (def, cb) => { const o = Object.assign({}, def, storage); if (cb) { cb(o); return; } return Promise.resolve(o); },
      set: (o) => { Object.assign(storage, o); return Promise.resolve(); },
    },
    onChanged: { addListener() {} },
  },
};
const ctx = {
  console, setTimeout, clearTimeout, Map, Set, JSON, Math, Date, String, Number, Array, Object, Error, Promise,
  performance: { now: () => Date.now() },
  getComputedStyle: () => ({ fontSize: '20px' }),
  requestAnimationFrame: (cb) => { rafQueue.push(cb); return rafQueue.length; },
  MutationObserver: class { observe() {} },
  document, chrome,
  location: { href: 'https://www.crunchyroll.com/watch/X1/ep', host: 'www.crunchyroll.com', pathname: '/watch/X1/ep' },
};
ctx.addEventListener = (type, fn) => { if (type === 'message') msgListeners.push(fn); };
ctx.postMessage = () => {};
vm.createContext(ctx);
vm.runInContext('globalThis.window = globalThis;', ctx);
vm.runInContext(read('src/parse.js'), ctx);
vm.runInContext(read('src/content.js'), ctx);

const pump = (n = 1) => { for (let i = 0; i < n; i++) { const cb = rafQueue.shift(); if (cb) cb(); } };
const vtt = 'WEBVTT\n\n1\n00:00:00.000 --> 00:00:02.000\nWhat are you doing?\n\n' +
  '2\n00:00:02.000 --> 00:00:04.000\nI am here.\n\n' +
  '3\n00:00:04.000 --> 00:00:06.000\nSee you.\n';

pump();
msgListeners[0]({ source: vm.runInContext('window', ctx), data: { __subx: 1, kind: 'sub', url: 'https://x/sub.vtt', text: vtt } });
pump(2);
const early = body.childNodes.find((n) => n.id === 'subx-overlay');
assert.match(early.firstChild.textContent, /Pause dulu/, 'belum siap → minta pause');
await new Promise((r) => setTimeout(r, 1400));

assert.ok(translateCalls >= 3, 'cue yang gagal dicoba ulang: ' + translateCalls + ' panggilan');
pump(2);
const overlay = body.childNodes.find((n) => n.id === 'subx-overlay');
assert.ok(overlay, 'overlay dibuat');
assert.equal(overlay.firstChild.textContent, 'ID:What are you doing?', 'cue aktif tampil Indonesia setelah retry');

const settled = translateCalls;
await new Promise((r) => setTimeout(r, 700));
assert.equal(translateCalls, settled, 'berhenti memanggil setelah semua berhasil');

// Retrigger dari halaman debug: semua cue sudah diterjemah → tidak ada yang pending.
let answer = null;
rtListeners[0]({ type: 'retranslate' }, {}, (r) => { answer = r; });
assert.equal(answer.ok, true, 'retranslate berhasil');
assert.equal(answer.pending, 0, 'retranslate menjawab jumlah cue pending');

console.log('retry: ok');
