// node test/content.test.mjs — jalankan content.js di lingkungan tiruan minim.
import fs from 'node:fs';
import vm from 'node:vm';
import assert from 'node:assert/strict';

const read = (p) => fs.readFileSync(new URL('../' + p, import.meta.url), 'utf8');

function makeEl(tag) {
  const el = {
    tagName: String(tag).toUpperCase(),
    id: '',
    style: {},
    childNodes: [],
    parentElement: null,
    textContent: '',
    appendChild(c) { c.parentElement = el; el.childNodes.push(c); return c; },
    contains() { return false; },
    get firstChild() { return el.childNodes[0] || null; },
  };
  return el;
}

const translated = [];
const rtListeners = [];
const vtt = 'WEBVTT\n\n1\n00:00:01.000 --> 00:00:04.000\nHello there\n\n2\n00:00:05.000 --> 00:00:07.000\nSecond line\n';

const video = {
  currentTime: 2,
  paused: false,
  isConnected: true,
  textTracks: [],
  getBoundingClientRect: () => ({ top: 0, left: 0, right: 800, bottom: 450, width: 800, height: 450 }),
  querySelectorAll: () => [],
  contains: () => false,
};

const rafQueue = [];
const msgListeners = [];
const keydownListeners = [];
const body = makeEl('body');
const document = {
  body,
  fullscreenElement: null,
  documentElement: makeEl('html'),
  querySelector: (sel) => (sel === 'video' ? video : null),
  createElement: (tag) => makeEl(tag),
  addEventListener: () => {},
};

const storage = {};
const chrome = {
  runtime: {
    sendMessage: (msg, cb) => {
      if (msg.type === 'translate') {
        translated.push(...msg.strings);
        cb({ ok: true, out: msg.strings.map((s) => 'ID:' + s) });
      } else cb({ ok: true });
    },
    onMessage: { addListener: (fn) => rtListeners.push(fn) },
    getManifest: () => ({ version: 'test' }),
  },
  storage: {
    local: {
      get: (def, cb) => {
        const out = Object.assign({}, def, storage);
        if (cb) { cb(out); return; }
        return Promise.resolve(out);
      },
      set: (obj) => { Object.assign(storage, obj); return Promise.resolve(); },
    },
    onChanged: { addListener: () => {} },
  },
};

const ctx = {
  console, setTimeout, clearTimeout, Map, Set, JSON, Math, Date, String, Number, Array, Object, Error, Promise,
  performance: { now: () => Date.now() },
  getComputedStyle: () => ({ fontSize: '20px' }),
  requestAnimationFrame: (cb) => { rafQueue.push(cb); return rafQueue.length; },
  MutationObserver: class { observe() {} },
  document,
  chrome,
  location: { href: 'https://www.crunchyroll.com/watch/X1/ep', host: 'www.crunchyroll.com', pathname: '/watch/X1/ep' },
};
ctx.addEventListener = (type, fn) => {
  if (type === 'message') msgListeners.push(fn);
  else if (type === 'keydown') keydownListeners.push(fn);
};
ctx.postMessage = () => {};

vm.createContext(ctx);
vm.runInContext('globalThis.window = globalThis;', ctx);
vm.runInContext(read('src/parse.js'), ctx);
vm.runInContext(read('src/content.js'), ctx);

// Satu frame = satu tick. tick mendaftarkan frame berikutnya.
function pump(n = 1) {
  for (let i = 0; i < n; i++) {
    const cb = rafQueue.shift();
    if (!cb) return;
    cb();
  }
}

// Boot: tick pertama mendeteksi video.
assert.ok(rafQueue.length, 'requestAnimationFrame harus dipanggil');
pump();

// Kirim file subtitle seperti yang dilakukan hook.
assert.equal(msgListeners.length, 1, 'listener message terpasang');
msgListeners[0]({ source: vm.runInContext('window', ctx), data: { __subx: 1, kind: 'sub', url: 'https://x/sub.vtt', text: vtt } });

await new Promise((r) => setTimeout(r, 10));

assert.deepEqual(translated, ['Hello there', 'Second line'], 'cue dikirim untuk diterjemah');

// Render pada detik ke-2 harus menampilkan terjemahan cue pertama.
pump(2);
const overlay = body.childNodes.find((n) => n.id === 'subx-overlay');
assert.ok(overlay, 'overlay dibuat');
assert.equal(overlay.firstChild.textContent, 'ID:Hello there');

// Di luar rentang cue -> kosong.
video.currentTime = 4.5;
pump(2);
assert.equal(overlay.firstChild.textContent, '');

// URL manual harus menimpa subtitle otomatis, termasuk URL yang sama.
assert.equal(rtListeners.length, 1, 'listener runtime terpasang');
const manualVtt = 'WEBVTT\n\n1\n00:00:10.000 --> 00:00:12.000\nこんにちは\n';
rtListeners[0]({ type: 'subText', text: manualVtt, url: 'https://x/manual.vtt', manual: true }, {}, () => {});
await new Promise((r) => setTimeout(r, 10));
assert.ok(translated.includes('こんにちは'), 'URL manual non-Inggris diterjemah');
video.currentTime = 11;
pump(2);
assert.equal(overlay.firstChild.textContent, 'ID:こんにちは', 'cue manual tampil');

// Pindah episode tanpa reload: SRT baru harus menggantikan cue episode lama.
const vtt2 = 'WEBVTT\n\n1\n00:00:01.000 --> 00:00:04.000\nBrand new line\n';
ctx.location.href = 'https://www.crunchyroll.com/watch/X2/ep-two';
ctx.location.pathname = '/watch/X2/ep-two';
msgListeners[0]({ source: vm.runInContext('window', ctx), data: { __subx: 1, kind: 'sub', url: 'https://x/sub2.vtt', text: vtt2 } });
await new Promise((r) => setTimeout(r, 10));
assert.ok(translated.includes('Brand new line'), 'SRT episode baru diproses');
video.currentTime = 2;
pump(2);
assert.equal(overlay.firstChild.textContent, 'ID:Brand new line', 'cue episode baru tampil');

// Offset cue: ] menunda, [ memajukan, \\ reset. Disimpan per halaman.
assert.equal(keydownListeners.length, 1, 'listener keydown terpasang');
const key = (k) => keydownListeners[0]({
  key: k, target: { tagName: 'BODY' }, altKey: false, ctrlKey: false, metaKey: false, shiftKey: false,
  preventDefault() {}, stopPropagation() {},
});
video.currentTime = 1;
pump(2);
assert.equal(overlay.firstChild.textContent, 'ID:Brand new line');
key(']');
key(']');
pump(2);
assert.equal(overlay.firstChild.textContent, '', 'offset +0.2s menunda cue');
assert.equal(storage.subOff.ms, 200, 'offset disimpan');
assert.equal(storage.subOff.href, ctx.location.href, 'offset disimpan per halaman');
video.currentTime = 1.25;
pump(2);
assert.equal(overlay.firstChild.textContent, 'ID:Brand new line', 'cue tampil setelah +0.2s');
video.currentTime = 1;
pump(2);
assert.equal(overlay.firstChild.textContent, '', 'playhead +0.2s masih sebelum cue');
key('\\');
pump(2);
assert.equal(overlay.firstChild.textContent, 'ID:Brand new line', 'reset offset menampilkan cue lagi');

// Popup mengatur offset lewat pesan; frame tanpa video tidak menjawab.
let offReply = null;
rtListeners[0]({ type: 'offset', ms: 200 }, {}, (r) => { offReply = r; });
pump(2);
assert.equal(offReply && offReply.ms, 200, 'pesan offset mengubah nilai');
assert.equal(overlay.firstChild.textContent, '', 'pesan offset menunda cue');
rtListeners[0]({ type: 'offset', ms: 0 }, {}, () => {});
pump(2);
assert.equal(overlay.firstChild.textContent, 'ID:Brand new line', 'pesan offset 0 menampilkan cue lagi');

console.log('content: ok');