// config.mjs — Konfigurasi bot. TESTNET SAJA. Tidak ada key di sini.
// Key testnet dibaca dari environment variable atau file secrets lokal
// (default: ~/.config/binance-testnet/.env, mode 0600). JANGAN commit key.
import { readFileSync, existsSync, statSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';

export const TESTNET_BASE = 'https://testnet.binancefuture.com';

// Penjaga: base URL tidak boleh diubah ke host real. Kalau ada yang mencoba
// mengarahkan bot ke api.binance.com / fapi.binance.com, langsung gagal.
if (!TESTNET_BASE.includes('testnet')) {
  throw new Error('REFUSAL: base URL bukan testnet. Bot ini HANYA untuk testnet.');
}

export const DEFAULTS = {
  notional: 14.5, // USDT testnet per trade (meniru rencana Dika: ~$14,50)
  slPct: 0.0145, // SL -1,45% dari entry
  tp1Pct: 0.02, // TP1 +2%
  tp2Pct: 0.04, // TP2 +4% (info saja — TP1 menutup seluruh posisi)
  dailyStop: -0.3, // berhenti buka posisi baru kalau rugi harian testnet sudah -0,30 USDT
  minQuoteVolume: 50_000_000, // volume futures 24 jam minimum (USDT)
  min24hRangePct: 0.08, // range 24 jam minimum 8%
  max24hMovePct: 0.6, // abaikan simbol yang bergerak >60% dalam 24 jam (artefak testnet)
  min1hMovePct: 0.005, // pergerakan 1 jam minimum 0,5%
  topCandidates: 10, // kandidat teratas yang diperiksa klines 1 jamnya
  recvWindow: 5000,
};

function parseEnvFile(path) {
  const out = {};
  if (!existsSync(path)) return out;
  const st = statSync(path);
  if ((st.mode & 0o777) !== 0o600) {
    console.warn(
      `[WARN] File secrets ${path} permission-nya ${(st.mode & 0o777).toString(8)} (bukan 0600). ` +
        'Jalankan: chmod 600 ' + path,
    );
  }
  for (const line of readFileSync(path, 'utf8').split('\n')) {
    const t = line.trim();
    if (!t || t.startsWith('#')) continue;
    const i = t.indexOf('=');
    if (i > 0) out[t.slice(0, i).trim()] = t.slice(i + 1).trim().replace(/^["']|["']$/g, '');
  }
  return out;
}

export function loadSecrets() {
  // Prioritas: environment variable > file secrets yang ditunjuk env
  // BINANCE_TESTNET_SECRETS_FILE > file default ~/.config/binance-testnet/.env
  const fromEnv = {
    apiKey: process.env.BINANCE_TESTNET_API_KEY || '',
    apiSecret: process.env.BINANCE_TESTNET_API_SECRET || '',
  };
  if (fromEnv.apiKey && fromEnv.apiSecret) return { ...fromEnv, source: 'env' };

  const file =
    process.env.BINANCE_TESTNET_SECRETS_FILE ||
    join(homedir(), '.config', 'binance-testnet', '.env');
  const parsed = parseEnvFile(file);
  const apiKey = fromEnv.apiKey || parsed.BINANCE_TESTNET_API_KEY || '';
  const apiSecret = fromEnv.apiSecret || parsed.BINANCE_TESTNET_API_SECRET || '';
  return { apiKey, apiSecret, source: apiKey ? `file:${file}` : 'none' };
}

export function loadConfig(argv = process.argv.slice(2)) {
  const flags = new Set(argv.filter((a) => a.startsWith('--')));
  const getVal = (name) => {
    const i = argv.indexOf(name);
    return i >= 0 && argv[i + 1] ? argv[i + 1] : undefined;
  };
  const envLive = process.env.BINANCE_TESTNET_LIVE === 'true';
  const live = flags.has('--live') || envLive;
  const dryRun = flags.has('--dry-run') || (!live && !envLive);

  return {
    ...DEFAULTS,
    mode: live ? 'live-testnet' : 'dry-run',
    dryRun,
    live,
    forceSymbol: getVal('--symbol') || undefined,
    notional: Number(getVal('--notional') || process.env.BOT_NOTIONAL || DEFAULTS.notional),
    dataDir: process.env.BOT_DATA_DIR || new URL('.', import.meta.url).pathname,
    statusOnly: flags.has('--status'),
    help: flags.has('--help') || flags.has('-h'),
  };
}
