// binance.mjs — Klien REST Binance Futures TESTNET.
// HANYA memanggil https://testnet.binancefuture.com. Tidak ada endpoint real.
// Signing HMAC-SHA256 untuk request yang butuh API key (hanya dipakai mode live).
import { createHmac } from 'node:crypto';
import { TESTNET_BASE } from './config.mjs';

const TIMEOUT_MS = 15_000;

function qs(params) {
  const p = new URLSearchParams();
  for (const [k, v] of Object.entries(params)) {
    if (v !== undefined && v !== null && v !== '') p.set(k, String(v));
  }
  return p.toString();
}

async function getJson(url) {
  const res = await fetch(url, { signal: AbortSignal.timeout(TIMEOUT_MS) });
  const text = await res.text();
  let data;
  try {
    data = JSON.parse(text);
  } catch {
    throw new Error(`Testnet menjawab bukan-JSON (HTTP ${res.status}): ${text.slice(0, 200)}`);
  }
  if (!res.ok) {
    throw new Error(`Testnet error HTTP ${res.status}: ${data.msg || text.slice(0, 200)}`);
  }
  return data;
}

/** GET publik (tanpa key): harga, mark price, ticker 24 jam, klines, exchangeInfo. */
export async function publicGet(path, params = {}) {
  const q = qs(params);
  return getJson(`${TESTNET_BASE}${path}${q ? `?${q}` : ''}`);
}

export async function getMarkPrice(symbol) {
  const d = await publicGet('/fapi/v1/premiumIndex', { symbol });
  return { markPrice: parseFloat(d.markPrice), fundingRate: parseFloat(d.lastFundingRate) };
}

export async function getKlines(symbol, interval, limit = 3, startTime) {
  const rows = await publicGet('/fapi/v1/klines', { symbol, interval, limit, startTime });
  return rows.map((r) => ({
    openTime: r[0],
    open: parseFloat(r[1]),
    high: parseFloat(r[2]),
    low: parseFloat(r[3]),
    close: parseFloat(r[4]),
    volume: parseFloat(r[5]),
    closeTime: r[6],
  }));
}

export async function getSymbolFilters(symbol) {
  const info = await publicGet('/fapi/v1/exchangeInfo', { symbol });
  const s = info.symbols?.[0];
  if (!s) throw new Error(`Simbol ${symbol} tidak ada di testnet.`);
  const priceFilter = s.filters.find((f) => f.filterType === 'PRICE_FILTER');
  const lotFilter = s.filters.find((f) => f.filterType === 'LOT_SIZE');
  const notionalFilter = s.filters.find((f) => f.filterType === 'MIN_NOTIONAL');
  return {
    symbol: s.symbol,
    pricePrecision: s.pricePrecision,
    quantityPrecision: s.quantityPrecision,
    tickSize: parseFloat(priceFilter.tickSize),
    minPrice: parseFloat(priceFilter.minPrice),
    stepSize: parseFloat(lotFilter.stepSize),
    minQty: parseFloat(lotFilter.minQty),
    minNotional: notionalFilter ? parseFloat(notionalFilter.notional) : 0,
    status: s.status,
  };
}

/** Klien signed — hanya untuk mode live-testnet. */
export class TestnetClient {
  constructor(apiKey, apiSecret, recvWindow = 5000) {
    if (!apiKey || !apiSecret) throw new Error('API key/secret testnet belum ada.');
    this.apiKey = apiKey;
    this.apiSecret = apiSecret;
    this.recvWindow = recvWindow;
  }

  async signed(method, path, params = {}) {
    const body = { ...params, timestamp: Date.now(), recvWindow: this.recvWindow };
    const query = qs(body);
    const signature = createHmac('sha256', this.apiSecret).update(query).digest('hex');
    const url = `${TESTNET_BASE}${path}?${query}&signature=${signature}`;
    const res = await fetch(url, {
      method,
      headers: { 'X-MBX-APIKEY': this.apiKey },
      signal: AbortSignal.timeout(TIMEOUT_MS),
    });
    const text = await res.text();
    let data;
    try {
      data = JSON.parse(text);
    } catch {
      throw new Error(`Testnet menjawab bukan-JSON (HTTP ${res.status})`);
    }
    if (!res.ok) throw new Error(`Order gagal HTTP ${res.status}: ${data.msg || text.slice(0, 200)}`);
    return data;
  }

  placeMarketOrder(symbol, side, quantity) {
    return this.signed('POST', '/fapi/v1/order', { symbol, side, type: 'MARKET', quantity });
  }

  placeStopOrder(symbol, side, type, stopPrice) {
    // closePosition=true: order menutup seluruh posisi (gaya Dika: TP1 = full close).
    return this.signed('POST', '/fapi/v1/order', {
      symbol,
      side,
      type,
      stopPrice,
      closePosition: 'true',
      workingType: 'MARK_PRICE',
    });
  }

  async getPosition(symbol) {
    const rows = await this.signed('GET', '/fapi/v2/positionRisk', { symbol });
    const p = rows?.[0];
    return p ? { amount: parseFloat(p.positionAmt), entryPrice: parseFloat(p.entryPrice) } : null;
  }

  async getUsdtBalance() {
    const rows = await this.signed('GET', '/fapi/v2/balance');
    const b = rows.find((r) => r.asset === 'USDT');
    return b ? parseFloat(b.balance) : null;
  }
}
