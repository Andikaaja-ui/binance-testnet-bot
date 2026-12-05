// strategy.mjs — Screening + hitung level, meniru aturan scalping Dika:
// cari USDT perpetual yang volatil (pergerakan 1 jam besar, volume memadai),
// lalu entry/SL/TP dari harga live. Notional ~14,50 USDT, SL -1,45%,
// TP1 +2% (full close), TP2 +4% (info). Maksimal 1 posisi terbuka.
import { publicGet, getKlines, getMarkPrice, getSymbolFilters } from './binance.mjs';

/** Bulatkan ke bawah ke kelipatan step (untuk qty). */
export function floorToStep(value, step) {
  const n = Math.floor(value / step + 1e-9) * step;
  return Number(n.toFixed(10));
}

/** Bulatkan ke kelipatan tick terdekat (untuk harga SL/TP). */
export function roundToTick(value, tick) {
  return Number((Math.round(value / tick) * tick).toFixed(10));
}

/**
 * Tick adaptif berdasarkan besar harga. DIPAKAI karena exchangeInfo testnet
 * Binance sering mengembalikan filter placeholder yang tidak masuk akal
 * (mis. tickSize 0,10 + minPrice 261,10 untuk SEMUA simbol, termasuk koin
 * seharga $0,04). Kalau tickSize dari exchange terlihat waras, pakai itu;
 * kalau tidak, pakai tick adaptif ini supaya SL/TP tetap bisa dihitung.
 */
export function adaptiveTick(price) {
  if (price >= 1000) return 0.1;
  if (price >= 100) return 0.01;
  if (price >= 10) return 0.001;
  if (price >= 1) return 0.0001;
  if (price >= 0.1) return 0.00001;
  if (price >= 0.01) return 0.000001;
  if (price >= 0.001) return 0.0000001;
  return 0.00000001;
}

/**
 * Screening:
 * 1. Ambil semua ticker 24 jam, saring USDT perpetual dengan volume dan range cukup.
 * 2. Ambil 10 teratas berdasarkan |perubahan 24 jam|, cek klines 1 jam untuk
 *    pergerakan 1 jam (candle tertutup terakhir vs sebelumnya).
 * 3. Urutkan: momentum searah (1 jam & 24 jam sama arah) didahulukan.
 */
export async function screen(cfg) {
  const all = await publicGet('/fapi/v1/ticker/24hr');
  const perps = all.filter((t) => t.symbol.endsWith('USDT') && t.symbol !== 'USDCUSDT');

  const liquid = perps.filter((t) => {
    const qv = parseFloat(t.quoteVolume);
    const high = parseFloat(t.highPrice);
    const low = parseFloat(t.lowPrice);
    const range = low > 0 ? (high - low) / low : 0;
    const chg24 = Math.abs(parseFloat(t.priceChangePercent)) / 100;
    return qv >= cfg.minQuoteVolume && range >= cfg.min24hRangePct && chg24 <= cfg.max24hMovePct;
  });

  if (liquid.length === 0) return { candidates: [], reason: 'tidak ada simbol yang lolos filter volume/range 24 jam' };

  const ranked = [...liquid]
    .sort((a, b) => Math.abs(parseFloat(b.priceChangePercent)) - Math.abs(parseFloat(a.priceChangePercent)))
    .slice(0, cfg.topCandidates);

  const checked = [];
  for (const t of ranked) {
    try {
      const kl = await getKlines(t.symbol, '1h', 3);
      if (kl.length < 3) continue;
      const prev = kl[kl.length - 3]; // candle tertutup sebelumnya
      const last = kl[kl.length - 2]; // candle tertutup terakhir
      const chg1h = (last.close - prev.close) / prev.close;
      if (Math.abs(chg1h) < cfg.min1hMovePct) continue;
      const side = chg1h > 0 ? 'LONG' : 'SHORT';
      const chg24 = parseFloat(t.priceChangePercent) / 100;
      const aligned = Math.sign(chg1h) === Math.sign(chg24);
      checked.push({
        symbol: t.symbol,
        side,
        chg1h,
        chg24,
        aligned,
        quoteVolume: parseFloat(t.quoteVolume),
        lastPrice: parseFloat(t.lastPrice),
      });
    } catch (e) {
      console.warn(`[WARN] klines ${t.symbol} gagal: ${e.message}`);
    }
  }

  if (checked.length === 0) {
    return { candidates: [], reason: 'tidak ada kandidat dengan pergerakan 1 jam >= ' + (cfg.min1hMovePct * 100).toFixed(1) + '%' };
  }

  checked.sort((a, b) => Number(b.aligned) - Number(a.aligned) || Math.abs(b.chg1h) - Math.abs(a.chg1h));

  // Kalau user memaksa simbol tertentu (--symbol), pakai itu apa pun hasilnya.
  if (cfg.forceSymbol) {
    const forced = checked.find((c) => c.symbol === cfg.forceSymbol.toUpperCase());
    if (forced) return { candidates: [forced], reason: 'simbol dipaksa lewat --symbol' };
    return { candidates: [], reason: `simbol ${cfg.forceSymbol} tidak lolos screening (cek manual)` };
  }

  return { candidates: checked, reason: checked[0].aligned ? 'momentum 1 jam & 24 jam searah' : 'momentum 1 jam terkuat (tidak searah 24 jam — hati-hati)' };
}

/** Hitung level entry/SL/TP dari mark price live + filter simbol. */
export async function computeLevels(candidate, cfg) {
  const { markPrice, fundingRate } = await getMarkPrice(candidate.symbol);
  const f = await getSymbolFilters(candidate.symbol);
  if (f.status !== 'TRADING') return { ok: false, reason: `${candidate.symbol} status ${f.status}` };

  const entry = markPrice;
  const dir = candidate.side === 'LONG' ? 1 : -1;

  // Filter testnet sering placeholder: tickSize dianggap waras hanya kalau
  // jauh lebih kecil dari harga (tick > 2% harga = tidak masuk akal).
  const tickSane = f.tickSize > 0 && f.tickSize < entry * 0.02;
  const tick = tickSane ? f.tickSize : adaptiveTick(entry);
  const tickNote = tickSane ? '' : ` [tickSize testnet ${f.tickSize} tidak masuk akal, pakai tick adaptif ${tick}]`;

  const sl = roundToTick(entry * (1 - dir * cfg.slPct), tick);
  const tp1 = roundToTick(entry * (1 + dir * cfg.tp1Pct), tick);
  const tp2 = roundToTick(entry * (1 + dir * cfg.tp2Pct), tick);

  // Validasi level hasil pembulatan tick.
  const levelsValid =
    sl > 0 && tp1 > 0 && tp2 > 0 && sl !== entry && tp1 !== entry &&
    (dir === 1 ? sl < entry && entry < tp1 && tp1 < tp2 : sl > entry && entry > tp1 && tp1 > tp2);
  if (!levelsValid) {
    return {
      ok: false,
      reason: `level ${candidate.symbol} tidak valid setelah pembulatan tick (entry ${entry}, tick ${tick} -> SL ${sl}, TP1 ${tp1}) — lewati`,
    };
  }
  // MIN_NOTIONAL hanya diberlakukan kalau filter testnet-nya waras
  // (di testnet nilainya placeholder 50 untuk semua simbol).
  if (tickSane && f.minNotional > 0 && cfg.notional < f.minNotional) {
    return {
      ok: false,
      reason: `notional ${cfg.notional} USDT < minNotional ${f.minNotional} USDT untuk ${candidate.symbol}`,
    };
  }

  const qty = floorToStep(cfg.notional / entry, f.stepSize);

  if (qty <= 0 || qty < f.minQty) {
    return {
      ok: false,
      reason: `notional ${cfg.notional} USDT terlalu kecil untuk ${candidate.symbol} (qty ${qty} < minQty ${f.minQty}; harga ${entry} terlalu mahal)`,
    };
  }

  const pnlSl = (sl - entry) * qty * dir;
  const pnlTp1 = (tp1 - entry) * qty * dir;
  const pnlTp2 = (tp2 - entry) * qty * dir;

  return {
    ok: true,
    symbol: candidate.symbol,
    side: candidate.side,
    entry,
    qty,
    sl,
    tp1,
    tp2,
    fundingRate,
    tickSize: f.tickSize,
    tick, // tick efektif yang dipakai (adaptif kalau filter testnet kacau)
    pricePrecision: f.pricePrecision,
    quantityPrecision: f.quantityPrecision,
    estPnl: { sl: pnlSl, tp1: pnlTp1, tp2: pnlTp2 },
    note: 'Estimasi PnL mengabaikan fee (testnet taker ~0,04%) — realisasi bisa lebih kecil.' + tickNote,
  };
}

/**
 * Cek candle 1 menit sejak posisi dibuka: apakah SL atau TP1 sudah tersentuh
 * (aturan wick Dika — jangan hanya lihat harga saat ini).
 * Mengembalikan { outcome: 'SL'|'TP1'|null, hitAt }.
 */
export async function checkWickOutcome(position) {
  const kl = await getKlines(position.symbol, '1m', 1000, position.openedAt);
  let slAt = null;
  let tpAt = null;
  for (const c of kl) {
    if (slAt === null) {
      const hit = position.side === 'LONG' ? c.low <= position.sl : c.high >= position.sl;
      if (hit) slAt = c.openTime;
    }
    if (tpAt === null) {
      const hit = position.side === 'LONG' ? c.high >= position.tp1 : c.low <= position.tp1;
      if (hit) tpAt = c.openTime;
    }
    if (slAt !== null && tpAt !== null) break;
  }
  if (slAt !== null && (tpAt === null || slAt <= tpAt)) return { outcome: 'SL', hitAt: slAt };
  if (tpAt !== null) return { outcome: 'TP1', hitAt: tpAt };
  return { outcome: null, hitAt: null };
}
