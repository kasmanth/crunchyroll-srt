// node test/partial.test.mjs — sudah ada hasil → subtitle + persen, tanpa blokir.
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
        // Balasan lambat: memberi jendela "sebagian sudah diterjemah".
        setTimeout(() => cb({ ok: true, out: msg.strings.map((s) => 'ID:' + s) }), 60);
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
const ts = (s) => '00:' + String(Math.floor(s / 60)).padStart(2, '0') + ':' + String(s % 60).padStart(2, '0') + '.000';
let vtt = 'WEBVTT\n\n';
for (let i = 0; i < 100; i++) vtt += i + '\n' + ts(i) + ' --> ' + ts(i + 1) + '\nL' + i + '\n\n';

pump();
msgListeners[0]({ source: vm.runInContext('window', ctx), data: { __subx: 1, kind: 'sub', url: 'https://x/sub.vtt', text: vtt } });

pump(2);
const overlay = body.childNodes.find((n) => n.id === 'subx-overlay');
assert.match(overlay.firstChild.textContent, /Pause dulu/, 'belum ada hasil sama sekali → minta pause');

await new Promise((r) => setTimeout(r, 90));
pump(2);
const partial = overlay.firstChild.textContent;
assert.match(partial, /^ID:L0\n\[\d+%\]$/, 'sudah ada hasil → subtitle + persen');
assert.ok(!/Pause dulu/.test(partial), 'tidak lagi memblokir');

await new Promise((r) => setTimeout(r, 400));
pump(2);
assert.equal(overlay.firstChild.textContent, 'ID:L0', 'selesai → persen hilang');

console.log('partial: ok');
