// Baca .env di root repo, tulis src/config.json (dipakai service worker).
// Jalankan ulang setiap kali .env berubah: node scripts/build.mjs
import fs from 'node:fs';
import path from 'node:path';

const root = path.resolve(new URL('..', import.meta.url).pathname);
const envPath = path.join(root, '.env');
const outPath = path.join(root, 'src', 'config.json');

const DEFAULTS = { enabled: true, provider: '', model: '', apiUrl: '', apiKey: '', header: '{}' };
const MAP = {
  LLM_PROVIDER: 'provider',
  LLM_MODEL: 'model',
  LLM_API_URL: 'apiUrl',
  LLM_API_KEY: 'apiKey',
  LLM_HEADER: 'header',
};

const conf = { ...DEFAULTS };
let raw = '';
try {
  raw = fs.readFileSync(envPath, 'utf8');
} catch {
  console.warn('.env tidak ada — config kosong. Buat .env dari .env.example.');
}

for (const line of raw.split(/\r?\n/)) {
  const m = /^\s*([A-Z0-9_]+)\s*=\s*(.*)$/.exec(line);
  if (!m) continue;
  const key = MAP[m[1]];
  if (!key) continue;
  let val = m[2].trim();
  if (/^(['"]).*\1$/.test(val)) val = val.slice(1, -1);
  conf[key] = val;
}

if (conf.header) {
  try { JSON.parse(conf.header); }
  catch { throw new Error('LLM_HEADER bukan JSON valid'); }
}

fs.writeFileSync(outPath, JSON.stringify(conf, null, 2) + '\n');

console.log('tulis ' + path.relative(root, outPath));
console.log('model=' + (conf.model || '-') + ' url=' + (conf.apiUrl || '-') +
  ' key=' + (conf.apiKey ? '***' : '-') + ' header=' + (conf.header ? 'ya' : '-'));