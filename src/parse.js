// Parser subtitle VTT/ASS. Classic script: dipakai content script dan test node.
(function (g) {
  'use strict';

  const ENT = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", nbsp: ' ' };

  function clean(s) {
    return (s || '')
      .replace(/\{[^}]*\}/g, '')        // tag ASS {\an8}, {\i1}
      .replace(/<[^>]+>/g, '')          // tag VTT <v A>, <c.x>
      .replace(/\\N|\\n/g, '\n')        // line break ASS
      .replace(/&(#x?[0-9a-f]+|[a-z]+);/gi, (m, e) => {
        if (e[0] === '#') {
          const n = e[1] === 'x' || e[1] === 'X' ? parseInt(e.slice(2), 16) : parseInt(e.slice(1), 10);
          return Number.isFinite(n) ? String.fromCodePoint(n) : m;
        }
        return ENT[e.toLowerCase()] || m;
      })
      .replace(/[ \t]+$/gm, '')
      .replace(/\n{3,}/g, '\n\n')
      .trim();
  }

  // 00:00:01.500 / 0:00:01.50 (ASS centidetik) / 1:02.500
  function cueTime(s) {
    const m = /(?:(\d+):)?(\d{1,2}):(\d{2})[.,](\d{1,3})/.exec(s || '');
    if (!m) return null;
    return +(m[1] || 0) * 3600 + +m[2] * 60 + +m[3] + +(m[4] + '00').slice(0, 3) / 1000;
  }

  function parseVTT(text) {
    const cues = [];
    const blocks = String(text).replace(/^\uFEFF/, '').replace(/\r/g, '').split(/\n{2,}/);
    for (const block of blocks) {
      const lines = block.split('\n');
      const i = lines.findIndex((l) => l.includes('-->'));
      if (i < 0) continue;
      const parts = lines[i].split('-->');
      const s = cueTime(parts[0]);
      const e = cueTime(parts[1]);
      if (s == null || e == null || e <= s) continue;
      const t = clean(lines.slice(i + 1).join('\n'));
      if (t) cues.push({ s: s, e: e, text: t });
    }
    return cues;
  }

  function parseASS(text) {
    const cues = [];
    for (const line of String(text).replace(/^\uFEFF/, '').split(/\r?\n/)) {
      if (line.indexOf('Dialogue:') !== 0) continue;
      const f = line.slice(9).split(',');
      if (f.length < 10) continue;
      const s = cueTime(f[1]);
      const e = cueTime(f[2]);
      if (s == null || e == null || e <= s) continue;
      const t = clean(f.slice(9).join(','));
      if (t) cues.push({ s: s, e: e, text: t });
    }
    return cues;
  }

  function parse(text) {
    const s = String(text || '');
    if (/^\s*\[Script Info\]/i.test(s) || /^Dialogue:/m.test(s)) return parseASS(s);
    return parseVTT(s);
  }

  // Map locale → {url, format} (atau string). Pilih yang berbahasa Inggris.
  function pickSubtitleUrl(data) {
    if (!data || typeof data !== 'object') return null;
    const urlOf = (map, k) => {
      const v = map[k];
      return typeof v === 'string' ? v : (v && v.url) || null;
    };
    const pick = (map) => {
      if (!map || typeof map !== 'object') return null;
      const keys = Object.keys(map);
      const order = ['en-US', 'en'].concat(keys.filter((k) => /^en/i.test(k)));
      for (const k of order) {
        const u = urlOf(map, k);
        if (u) return u;
      }
      return null;
    };
    return pick(data.subtitles) || pick(data.captions);
  }

  // Bahasa Indonesia di URL subtitle Crunchyroll: /subtitles/idid/… atau id-ID.
  function isIndonesianUrl(url) {
    return /(?:^|[\/_.-])(?:id[-_]?id|idid|indonesia)(?:[\/_.-]|$)/i.test(String(url || ''));
  }

  const ID_WORDS = /\b(yang|dan|tidak|kamu|aku|dengan|untuk|ini|itu|adalah|akan|sudah|bisa|dari|mereka|kita|juga|saja|apa|kenapa|bagaimana)\b/gi;
  const EN_WORDS = /\b(the|you|your|and|is|are|to|of|that|it|this|what|do|not|have|with|for|my|we|he|she)\b/gi;

  // Untuk teks subtitle: Indonesia kalau kata fungsi ID lebih banyak dari EN.
  function looksIndonesian(text) {
    const s = String(text || '');
    const id = (s.match(ID_WORDS) || []).length;
    const en = (s.match(EN_WORDS) || []).length;
    return id >= 2 && id > en;
  }

  g.SubxParse = {
    parse: parse,
    parseVTT: parseVTT,
    parseASS: parseASS,
    clean: clean,
    cueTime: cueTime,
    pickSubtitleUrl: pickSubtitleUrl,
    isIndonesianUrl: isIndonesianUrl,
    looksIndonesian: looksIndonesian,
    hasLetters: (s) => /[A-Za-z]/.test(s || ''),
  };
})(globalThis);