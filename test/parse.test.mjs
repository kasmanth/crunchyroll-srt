// node test/parse.test.mjs
import fs from 'node:fs';
import vm from 'node:vm';
import assert from 'node:assert/strict';

const ctx = vm.createContext({});
vm.runInContext(fs.readFileSync(new URL('../src/parse.js', import.meta.url), 'utf8'), ctx);
const P = ctx.SubxParse;

const vtt = `WEBVTT

1
00:00:01.000 --> 00:00:03.500 line:85%
<v Rina>Halo &amp; selamat datang

2
00:00:04.000 --> 00:00:05.000
< c.yellow >Baris dua
`;

const c1 = P.parse(vtt);
assert.equal(c1.length, 2);
assert.equal(c1[0].text, 'Halo & selamat datang');
assert.equal(c1[0].s, 1);
assert.equal(c1[0].e, 3.5);
assert.equal(c1[1].text, 'Baris dua');
assert.equal(c1[1].s, 4);

const ass = `[Script Info]
Title: x

[Events]
Format: Layer, Start, End, Style, Name, MarginL, MarginR, MarginV, Effect, Text
Dialogue: 0,0:00:01.50,0:00:03.00,Default,,0,0,0,,{\\an8}Nama saya, Budi\\NPanggil aku Budi
`;

const c2 = P.parse(ass);
assert.equal(c2.length, 1);
assert.equal(c2[0].s, 1.5);
assert.equal(c2[0].e, 3);
assert.equal(c2[0].text, 'Nama saya, Budi\nPanggil aku Budi');

assert.equal(P.cueTime('0:00:01.50'), 1.5);
assert.equal(P.cueTime('1:02.500'), 62.5);
assert.equal(P.cueTime('bukan waktu'), null);

assert.equal(P.hasLetters('[Music]'), true);
assert.equal(P.hasLetters('♪'), false);
assert.equal(P.parse('bukan subtitle').length, 0);

// Bentuk respons /playback/v4/.../play
assert.equal(P.pickSubtitleUrl({ subtitles: { 'en-US': { url: 'u-en', format: 'ass' }, 'es-419': { url: 'u-es' } } }), 'u-en');
assert.equal(P.pickSubtitleUrl({ subtitles: { 'en-GB': { url: 'u-gb' }, 'ja-JP': { url: 'u-jp' } } }), 'u-gb');
assert.equal(P.pickSubtitleUrl({ subtitles: {}, captions: { 'en-US': 'u-cc' } }), 'u-cc');
assert.equal(P.pickSubtitleUrl({ subtitles: { 'ja-JP': { url: 'u-jp' } } }), null);
assert.equal(P.pickSubtitleUrl(null), null);

// Subtitle Crunchyroll berbahasa Indonesia → overlay harus diam.
assert.equal(P.isIndonesianUrl('https://cdn/x/subtitles/idid/2026/subtitle.ass?t=1'), true);
assert.equal(P.isIndonesianUrl('https://cdn/x/id-ID/file.vtt'), true);
assert.equal(P.isIndonesianUrl('https://cdn/x/subtitles/enus/2026/subtitle.ass'), false);
assert.equal(P.looksIndonesian('Aku tidak tahu apa yang kamu maksud'), true);
assert.equal(P.looksIndonesian('I do not know what you mean'), false);
assert.equal(P.looksIndonesian('Hello there'), false);

console.log('parse: ok');