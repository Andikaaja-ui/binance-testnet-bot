// bot.mjs — Bot auto-trading Binance Futures TESTNET (uang palsu).
// Satu proses = satu evaluasi. Dijalankan cron tiap 30 menit:
//   node bot.mjs --once
//
// DEFAULT: DRY-RUN (hanya log sinyal, TIDAK kirim order).
// Mode live-testnet HANYA aktif kalau BINANCE_TESTNET_LIVE=true DAN
// API key testnet tersedia (env / file secrets lokal). Tanpa key -> gagal,
// bot tidak pernah trading buta.
//
// Alur tiap run:
//  1. Kalau ada posisi terbuka: cek candle 1 menit — SL/TP1 kena? Tutup & catat PnL.
//  2. Kalau rugi harian testnet sudah <= -0,30 USDT: berhenti, jangan buka posisi.
//  3. Kalau tidak ada posisi: screening -> hitung level -> dry-run: catat sinyal;
//     live: kirim market order + SL/TP di testnet, catat hasilnya.
import { loadConfig, loadSecrets } from './config.mjs';
import { TestnetClient, getMarkPrice } from './binance.mjs';
import { screen, computeLevels, checkWickOutcome, roundToTick } from './strategy.mjs';
import { loadState, saveState, logEvent, wibDateKey } from './state.mjs';

const HELP = `
Bot Binance Futures TESTNET — uang palsu, untuk latihan scalping.

Penggunaan:
  node bot.mjs --once              Satu evaluasi (default: dry-run, tanpa order)
  node bot.mjs --once --dry-run    Paksa dry-run
  node bot.mjs --once --live       Mode live-testnet (butuh BINANCE_TESTNET_LIVE=true + key testnet)
  node bot.mjs --once --symbol X  Paksa evaluasi simbol X (mis. --symbol STRKUSDT)
  node bot.mjs --status            Lihat posisi terbuka & PnL harian dari state.json
  node bot.mjs --help              Bantuan ini

Aturan (meniru rencana Dika): notional ~14,50 USDT, SL -1,45%, TP1 +2%
(full close), TP2 +4% (info), maks 1 posisi, stop harian -0,30 USDT.
Semua angka di sini adalah USDT TESTNET — bukan uang real.
`;

function fmt(n, d = 4) {
  const a = Math.abs(n);
  const max = a > 0 && a < 0.01 ? 8 : a > 0 && a < 1 ? 6 : d;
  return Number(n).toLocaleString('en-US', { minimumFractionDigits: 0, maximumFractionDigits: max });
}

function printSignal(levels, reason) {
  console.log(`\n[SINYAL] ${levels.symbol} ${levels.side} — ${reason}`);
  console.log(`  Entry : ${fmt(levels.entry)}`);
  console.log(`  Qty   : ${fmt(levels.qty, 6)} (notional ~${fmt(levels.qty * levels.entry, 2)} USDT)`);
  console.log(`  SL    : ${fmt(levels.sl)}  (estimasi ${fmt(levels.estPnl.sl, 2)} USDT)`);
  console.log(`  TP1   : ${fmt(levels.tp1)}  (estimasi ${fmt(levels.estPnl.tp1, 2)} USDT)`);
  console.log(`  TP2   : ${fmt(levels.tp2)}  (estimasi ${fmt(levels.estPnl.tp2, 2)} USDT)`);
  console.log(`  Funding: ${levels.fundingRate}`);
  console.log(`  ${levels.note}`);
}

function closePosition(state, position, outcome, closePrice, note) {
  const dir = position.side === 'LONG' ? 1 : -1;
  const pnl = (closePrice - position.entry) * position.qty * dir;
  const rec = {
    symbol: position.symbol,
    side: position.side,
    entry: position.entry,
    qty: position.qty,
    outcome,
    closePrice,
    pnl: Number(pnl.toFixed(4)),
    openedAt: position.openedAt,
    closedAt: new Date().toISOString(),
    mode: position.mode,
    note: note || '',
  };
  state.daily.realizedPnl = Number((state.daily.realizedPnl + pnl).toFixed(4));
  state.history.push(rec);
  state.openPosition = null;
  return rec;
}

async function main() {
  const cfg = loadConfig();
  if (cfg.help) {
    console.log(HELP);
    return;
  }

  const state = loadState(cfg.dataDir);

  if (cfg.statusOnly) {
    console.log(`Tanggal (WIB): ${state.daily.date}`);
    console.log(`PnL harian testnet: ${fmt(state.daily.realizedPnl, 2)} USDT`);
    console.log(`Posisi terbuka: ${state.openPosition ? `${state.openPosition.symbol} ${state.openPosition.side} @ ${state.openPosition.entry} (${state.openPosition.mode})` : 'tidak ada'}`);
    console.log(`Riwayat trade: ${state.history.length}`);
    for (const h of state.history.slice(-5)) {
      console.log(`  - ${h.symbol} ${h.side} ${h.outcome} PnL ${fmt(h.pnl, 2)} USDT (${h.mode})`);
    }
    return;
  }

  console.log(`=== Bot testnet — ${new Date().toISOString()} (WIB ${wibDateKey()}) — mode: ${cfg.mode} ===`);

  // 1) Posisi terbuka? Cek SL/TP lewat candle 1 menit (aturan wick).
  if (state.openPosition) {
    const pos = state.openPosition;
    console.log(`[POSISI] ${pos.symbol} ${pos.side} @ ${pos.entry}, SL ${pos.sl}, TP1 ${pos.tp1} (dibuka ${new Date(pos.openedAt).toISOString()})`);
    let closed = null;
    try {
      const wick = await checkWickOutcome(pos);
      if (wick.outcome) {
        const closePrice = wick.outcome === 'SL' ? pos.sl : pos.tp1;
        closed = closePosition(state, pos, wick.outcome, closePrice, `terdeteksi candle 1m ${new Date(wick.hitAt).toISOString()}`);
      }
    } catch (e) {
      console.warn(`[WARN] cek wick gagal: ${e.message} — posisi dibiarkan terbuka.`);
    }

    // Mode live: cek juga posisi real di exchange (sudah tertutup oleh order SL/TP?).
    if (!closed && cfg.live) {
      try {
        const secrets = loadSecrets();
        const client = new TestnetClient(secrets.apiKey, secrets.apiSecret);
        const p = await client.getPosition(pos.symbol);
        if (p && p.amount === 0) {
          const { markPrice } = await getMarkPrice(pos.symbol);
          const outcome = markPrice >= pos.tp1 && pos.side === 'LONG' ? 'TP1' : markPrice <= pos.sl && pos.side === 'LONG' ? 'SL' : 'MANUAL';
          closed = closePosition(state, pos, outcome, markPrice, 'posisi sudah 0 di exchange (ditutup order SL/TP)');
        }
      } catch (e) {
        console.warn(`[WARN] cek posisi live gagal: ${e.message}`);
      }
    }

    if (closed) {
      console.log(`[TUTUP] ${closed.symbol} ${closed.side} ${closed.outcome} @ ${fmt(closed.closePrice)} — PnL ${fmt(closed.pnl, 2)} USDT. PnL harian: ${fmt(state.daily.realizedPnl, 2)} USDT.`);
      logEvent(cfg.dataDir, { type: 'position_closed', ...closed, dailyPnl: state.daily.realizedPnl });
      saveState(cfg.dataDir, state);
    } else {
      const { markPrice } = await getMarkPrice(pos.symbol);
      const dir = pos.side === 'LONG' ? 1 : -1;
      const unreal = (markPrice - pos.entry) * pos.qty * dir;
      console.log(`[POSISI] masih terbuka. Mark ${fmt(markPrice)} — unrealized ~${fmt(unreal, 2)} USDT. Tidak buka posisi baru.`);
      logEvent(cfg.dataDir, { type: 'position_open', symbol: pos.symbol, side: pos.side, markPrice, unrealized: Number(unreal.toFixed(4)) });
      saveState(cfg.dataDir, state);
    }
    return;
  }

  // 2) Stop harian.
  if (state.daily.realizedPnl <= cfg.dailyStop) {
    console.log(`[STOP] Rugi harian testnet sudah ${fmt(state.daily.realizedPnl, 2)} USDT (batas ${cfg.dailyStop}). Berhenti trading hari ini.`);
    logEvent(cfg.dataDir, { type: 'daily_stop', dailyPnl: state.daily.realizedPnl });
    return;
  }

  // 3) Screening + level. Coba kandidat satu per satu sampai ada yang
  //    bisa dihitung levelnya (data testnet kadang kacau untuk 1 simbol).
  const { candidates, reason } = await screen(cfg);
  if (candidates.length === 0) {
    console.log(`[SKIP] Tidak ada kandidat: ${reason}`);
    logEvent(cfg.dataDir, { type: 'no_candidate', reason });
    return;
  }

  let levels = null;
  let candidate = null;
  for (const c of candidates) {
    const cNote = c.aligned ? 'momentum 1 jam & 24 jam searah' : 'momentum 1 jam terkuat (tidak searah 24 jam)';
    console.log(`[SCREEN] Kandidat: ${c.symbol} ${c.side} (1 jam ${fmt(c.chg1h * 100, 2)}%, 24 jam ${fmt(c.chg24 * 100, 2)}%, vol ${fmt(c.quoteVolume, 0)} USDT) — ${cNote}`);
    const lv = await computeLevels(c, cfg);
    if (lv.ok) {
      levels = lv;
      candidate = c;
      break;
    }
    console.log(`[SKIP] ${lv.reason}`);
    logEvent(cfg.dataDir, { type: 'level_skip', symbol: c.symbol, reason: lv.reason });
  }
  if (!levels) {
    console.log('[SKIP] Semua kandidat gagal dihitung levelnya.');
    logEvent(cfg.dataDir, { type: 'no_tradable_candidate', tried: candidates.map((c) => c.symbol) });
    return;
  }

  printSignal(levels, reason);
  logEvent(cfg.dataDir, { type: 'signal', mode: cfg.mode, ...levels, estPnl: levels.estPnl });

  // 4) Dry-run: berhenti di sini. Tidak ada order.
  if (cfg.dryRun) {
    const position = {
      symbol: levels.symbol,
      side: levels.side,
      entry: levels.entry,
      qty: levels.qty,
      sl: levels.sl,
      tp1: levels.tp1,
      tp2: levels.tp2,
      openedAt: Date.now(),
      mode: 'dry-run',
    };
    state.openPosition = position;
    saveState(cfg.dataDir, state);
    console.log('[DRY-RUN] Sinyal dicatat + posisi SIMULASI dibuka di state.json. TIDAK ada order dikirim.');
    return;
  }

  // 5) Mode live-testnet: butuh key, kirim market order + SL/TP.
  const secrets = loadSecrets();
  if (!secrets.apiKey || !secrets.apiSecret) {
    console.error('[ERROR] Mode live butuh API key testnet. Isi BINANCE_TESTNET_API_KEY/SECRET di env atau file ~/.config/binance-testnet/.env. Bot berhenti tanpa order.');
    process.exitCode = 2;
    return;
  }
  console.log(`[LIVE] Key testnet ditemukan (sumber: ${secrets.source}). Saldo dicek dulu...`);
  const client = new TestnetClient(secrets.apiKey, secrets.apiSecret, cfg.recvWindow);
  const balance = await client.getUsdtBalance();
  console.log(`[LIVE] Saldo USDT testnet: ${balance === null ? 'tidak terbaca' : fmt(balance, 2)}`);
  if (balance !== null && balance < cfg.notional) {
    console.error(`[ERROR] Saldo testnet (${fmt(balance, 2)} USDT) < notional ${cfg.notional} USDT. Klaim faucet testnet dulu. Bot berhenti tanpa order.`);
    process.exitCode = 2;
    return;
  }

  const side = levels.side === 'LONG' ? 'BUY' : 'SELL';
  const opp = levels.side === 'LONG' ? 'SELL' : 'BUY';
  const order = await client.placeMarketOrder(levels.symbol, side, levels.qty);
  const execPrice = parseFloat(order.avgPrice || levels.entry);
  console.log(`[LIVE] Market order terisi: ${order.orderId}, harga eksekusi ${fmt(execPrice)}, qty ${order.executedQty}`);

  // Hitung ulang SL/TP dari harga eksekusi sebenarnya (gaya Dika:
  // level dihitung dari harga entry AKTUAL, bukan rencana).
  const dir = levels.side === 'LONG' ? 1 : -1;
  const sl = roundToTick(execPrice * (1 - dir * cfg.slPct), levels.tickSize);
  const tp1 = roundToTick(execPrice * (1 + dir * cfg.tp1Pct), levels.tickSize);
  const tp2 = roundToTick(execPrice * (1 + dir * cfg.tp2Pct), levels.tickSize);

  let protectionOk = true;
  try {
    const slOrder = await client.placeStopOrder(levels.symbol, opp, 'STOP_MARKET', String(sl));
    console.log(`[LIVE] Order SL terpasang: ${slOrder.orderId} @ ${fmt(sl)}`);
  } catch (e) {
    protectionOk = false;
    console.error(`[BAHAYA] Order SL GAGAL dipasang: ${e.message} — posisi testnet TERBUKA TANPA SL!`);
  }
  try {
    const tpOrder = await client.placeStopOrder(levels.symbol, opp, 'TAKE_PROFIT_MARKET', String(tp1));
    console.log(`[LIVE] Order TP1 terpasang: ${tpOrder.orderId} @ ${fmt(tp1)}`);
  } catch (e) {
    protectionOk = false;
    console.error(`[BAHAYA] Order TP1 GAGAL dipasang: ${e.message}`);
  }

  state.openPosition = {
    symbol: levels.symbol,
    side: levels.side,
    entry: execPrice,
    qty: levels.qty,
    sl,
    tp1,
    tp2,
    openedAt: Date.now(),
    mode: 'live-testnet',
    orderId: order.orderId,
    protectionMissing: !protectionOk,
  };
  saveState(cfg.dataDir, state);
  logEvent(cfg.dataDir, {
    type: 'order_placed',
    symbol: levels.symbol,
    side: levels.side,
    entry: execPrice,
    qty: levels.qty,
    sl,
    tp1,
    orderId: order.orderId,
    protectionOk,
  });
  console.log(
    protectionOk
      ? '[LIVE] Posisi testnet terbuka + SL/TP terpasang. Semua tercatat di state.json.'
      : '[LIVE] Posisi testnet terbuka TAPI perlindungan tidak lengkap — cek manual di testnet.binancefuture.com!',
  );
}

main().catch((e) => {
  console.error(`[FATAL] ${e.message}`);
  process.exitCode = 1;
});
