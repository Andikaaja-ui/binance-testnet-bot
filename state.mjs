// state.mjs — State lokal bot: posisi terbuka + PnL harian.
// Disimpan di state.json di folder bot (DIGITIGNORE — jangan masuk repo).
// Tanggal harian memakai zona Asia/Jakarta (WIB), mengikuti hari Dika.
import { readFileSync, writeFileSync, existsSync, mkdirSync, appendFileSync } from 'node:fs';
import { join } from 'node:path';

export function wibDateKey(ts = Date.now()) {
  return new Intl.DateTimeFormat('en-CA', {
    timeZone: 'Asia/Jakarta',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).format(new Date(ts));
}

export function emptyState() {
  return { version: 1, openPosition: null, daily: { date: wibDateKey(), realizedPnl: 0 }, history: [] };
}

export function loadState(dataDir) {
  const path = join(dataDir, 'state.json');
  if (!existsSync(path)) return emptyState();
  try {
    const s = JSON.parse(readFileSync(path, 'utf8'));
    if (!s || typeof s !== 'object') return emptyState();
    // Ganti hari: reset PnL harian.
    if (s.daily?.date !== wibDateKey()) s.daily = { date: wibDateKey(), realizedPnl: 0 };
    if (!Array.isArray(s.history)) s.history = [];
    return s;
  } catch {
    console.warn('[WARN] state.json rusak, mulai dari state kosong.');
    return emptyState();
  }
}

export function saveState(dataDir, state) {
  writeFileSync(join(dataDir, 'state.json'), JSON.stringify(state, null, 2) + '\n', { mode: 0o600 });
}

export function logEvent(dataDir, event) {
  const dir = join(dataDir, 'logs');
  mkdirSync(dir, { recursive: true });
  const file = join(dir, `bot-${wibDateKey()}.jsonl`);
  appendFileSync(file, JSON.stringify({ ts: new Date().toISOString(), ...event }) + '\n');
}
