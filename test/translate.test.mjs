// node test/translate.test.mjs — background.js dengan API tiruan.
import fs from 'node:fs';
import vm from 'node:vm';
import assert from 'node:assert/strict';

const src = fs.readFileSync(new URL('../src/background.js', import.meta.url), 'utf8');

const storage = {};
let handler = (batch) => batch;
let calls = 0;
let httpFails = 0;

const chrome = {
  action: {
    onClicked: { addListener() {} },
    setBadgeText: async () => {},
    setBadgeBackgroundColor: async () => {},
    setTitle: async () => {},
  },
  storage: {
    local: {
      get: async (def) => Object.assign({}, def, storage),
      set: async (obj) => { Object.assign(storage, obj); },
    },
    onChanged: { addListener() {} },
  },
  contextMenus: { removeAll() {}, create() {}, onClicked: { addListener() {} } },
  runtime: {
    getURL: (p) => p,
    onInstalled: { addListener() {} },
    onStartup: { addListener() {} },
    onMessage: { addListener: (fn) => { chrome.__onMessage = fn; } },
  },
  tabs: { query: async () => [], sendMessage: async () => {}, reload() {}, create() {} },
};

const config = { enabled: true, model: 'm', apiUrl: 'https://api.test/v1', apiKey: 'k', header: '{}' };

function fakeFetch(url, init) {
  if (url === 'src/config.json') {
    return Promise.resolve({ ok: true, json: async () => config });
  }
  calls++;
  if (httpFails > 0) {
    httpFails--;
    return Promise.resolve({ ok: false, status: 500, text: async () => 'boom' });
  }
  const batch = JSON.parse(JSON.parse(init.body).messages[1].content);
  const content = JSON.stringify(handler(batch));
  return Promise.resolve({
    ok: true,
    status: 200,
    text: async () => JSON.stringify({ choices: [{ message: { content } }] }),
  });
}

const ctx = { console, chrome, fetch: fakeFetch, setTimeout, clearTimeout, Headers, AbortController,
  Map, Set, JSON, Math, Date, String, Number, Array, Object, Error, Promise, URL };
vm.createContext(ctx);
vm.runInContext(src, ctx);

function translate(strings) {
  return new Promise((resolve) => {
    const ret = chrome.__onMessage({ type: 'translate', strings }, {}, resolve);
    assert.equal(ret, true, 'listener harus async');
  });
}

// 1. Model membalas sumber Jepang sekali, lalu terjemahan benar.
let echoOnce = true;
handler = (batch) => batch.map((s) => { const out = echoOnce ? s : 'Halo'; echoOnce = false; return out; });
let r = await translate(['こんにちは']);
assert.equal(r.ok, true);
assert.equal(JSON.stringify(r.out), '["Halo"]', 'echo Jepang harus diulang');
assert.equal(storage.tcache['こんにちは'], 'Halo', 'hasil benar masuk cache');

// 2. Cache lama berisi teks Jepang tidak boleh dipakai.
storage.tcache = { おはよう: 'おはよう' };
calls = 99;
handler = () => ['Halo'];
r = await translate(['おはよう']);
assert.equal(JSON.stringify(r.out), '["Halo"]', 'cache Jepang diabaikan');
assert.equal(storage.tcache['おはよう'], 'Halo', 'cache diperbaiki');

// 3. Jumlah string salah → batch dipecah, bukan dibuang.
storage.tcache = {};
calls = 0;
const tr = { あ: 'A', い: 'B', う: 'C', え: 'D' };
handler = (batch) => (batch.length > 1 ? ['A'] : batch.map((s) => tr[s]));
r = await translate(['あ', 'い', 'う', 'え']);
assert.equal(JSON.stringify(r.out), '["A","B","C","D"]', 'batch count salah dipecah');

// 4. Echo terus-menerus → string kosong, tidak ada yang dicache.
storage.tcache = {};
const before = calls;
handler = (batch) => batch;
r = await translate(['さようなら']);
assert.equal(r.ok, true, 'echo menetap tidak boleh membatalkan permintaan');
assert.equal(JSON.stringify(r.out), '[""]', 'string gagal jadi kosong');
assert.ok(calls - before <= 2, 'maksimal dua panggilan untuk satu string');
assert.equal(storage.tcache['さようなら'], undefined, 'echo tidak boleh masuk cache');

// 5. Satu string bermasalah tidak membatalkan terjemahan string lain.
storage.tcache = {};
handler = (batch) => batch.map((s) => (s === 'こんにちは' ? s : 'Halo'));
r = await translate(['こんにちは', 'Hello']);
assert.equal(r.ok, true);
assert.equal(JSON.stringify(r.out), '["","Halo"]', 'hanya string bermasalah yang kosong');
assert.equal(storage.tcache['Hello'], 'Halo', 'string sukses tetap dicache');
assert.equal(storage.tcache['こんにちは'], undefined, 'string gagal tidak dicache');

// 6. Error 5xx diulang dengan jeda, bukan langsung membatalkan cue.
storage.tcache = {};
httpFails = 1;
handler = () => ['Halo'];
r = await translate(['こんにちは']);
assert.equal(r.ok, true, '5xx harus diulang');
assert.equal(JSON.stringify(r.out), '["Halo"]', 'hasil setelah retry dipakai');

// 7. Sumber Inggris yang dikembalikan apa adanya ditolak, bukan dicache.
storage.tcache = {};
handler = (batch) => batch;
r = await translate(['What are you doing?']);
assert.equal(JSON.stringify(r.out), '[""]', 'echo Inggris harus gagal');
assert.equal(storage.tcache['What are you doing?'], undefined, 'echo Inggris tidak dicache');
const lines = storage['dbg:bg'].lines;
assert.ok(lines.some((l) => /empty 1/.test(l) && /src EN/.test(l)), 'log menandai sumber Inggris gagal');

// 8. Terjemahan Inggris→Indonesia yang benar tetap lolos dan dicache.
storage.tcache = {};
handler = () => ['Apa yang sedang kamu lakukan?'];
r = await translate(['What are you doing?']);
assert.equal(JSON.stringify(r.out), '["Apa yang sedang kamu lakukan?"]', 'hasil Indonesia dipakai');
assert.equal(storage.tcache['What are you doing?'], 'Apa yang sedang kamu lakukan?', 'hasil Indonesia dicache');

// 9. 45 string dipecah 3 grup paralel; urutan hasil dan cache tetap benar.
storage.tcache = {};
calls = 0;
const many = Array.from({ length: 45 }, (_, i) => 'line ' + i);
handler = (batch) => batch.map((s) => 'ID:' + s);
r = await translate(many);
assert.equal(calls, 3, '45 string = 3 panggilan paralel');
assert.equal(r.out[0], 'ID:line 0', 'urutan hasil grup pertama');
assert.equal(r.out[44], 'ID:line 44', 'urutan hasil grup terakhir');
assert.equal(storage.tcache['line 44'], 'ID:line 44', 'cache hasil paralel tersimpan');

// 10. Cache per judul episode: pindah episode membuang cache lama.
function translateAs(strings, url) {
  return new Promise((resolve) => {
    const ret = chrome.__onMessage({ type: 'translate', strings }, { tab: { url } }, resolve);
    assert.equal(ret, true, 'listener harus async');
  });
}
storage.tcache = {};
let seq = 0;
handler = (batch) => batch.map((s) => 'v' + (++seq) + ':' + s);
r = await translateAs(['Same line'], 'https://www.crunchyroll.com/watch/G1/ep-one');
assert.equal(r.out[0], 'v1:Same line');
assert.ok(Object.keys(storage.tcache).some((k) => k.indexOf('/watch/G1/ep-one\u0000') === 0), 'cache memakai judul URL');
r = await translateAs(['Same line'], 'https://www.crunchyroll.com/watch/G2/ep-two');
assert.equal(r.out[0], 'v2:Same line', 'episode baru diterjemah ulang, bukan memakai cache lama');
assert.ok(Object.keys(storage.tcache).every((k) => k.indexOf('/watch/G2/ep-two\u0000') === 0), 'cache episode lama dibersihkan');
r = await translateAs(['Same line'], 'https://www.crunchyroll.com/watch/G1/ep-one');
assert.equal(r.out[0], 'v3:Same line', 'kembali ke episode lama juga terjemah ulang');

console.log('translate: ok');
