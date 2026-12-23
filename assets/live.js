/**
 * Live browser data client for Bybit v5 and OKX v5 public REST APIs.
 * Both APIs support CORS directly from GitHub Pages with zero backend.
 */
const cache = new Map();
const TTL_MS = 30_000;

async function fetchJson(url, timeoutMs = 6000) {
  const hit = cache.get(url);
  if (hit && Date.now() - hit.ts < TTL_MS) return hit.data;
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), timeoutMs);
  try {
    const res = await fetch(url, { signal: ctrl.signal });
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    const data = await res.json();
    cache.set(url, { ts: Date.now(), data });
    return data;
  } finally {
    clearTimeout(timer);
  }
}

export async function loadBybitTickers() {
  const json = await fetchJson('https://api.bybit.com/v5/market/tickers?category=linear');
  const map = new Map();
  for (const row of (json?.result?.list || [])) {
    if (!row.symbol?.endsWith('USDT')) continue;
    const base = row.symbol.slice(0, -4);
    map.set(base, {
      symbol: row.symbol,
      base,
      price: Number(row.lastPrice) || 0,
      markPrice: Number(row.markPrice) || Number(row.lastPrice) || 0,
      funding8h: Number(row.fundingRate) || 0,
      volume24h: Number(row.turnover24h) || 0,
      openInterestUsd: Number(row.openInterestValue) || 0,
      change24hPct: (Number(row.price24hPcnt) || 0) * 100,
    });
  }
  return map;
}

export async function loadOkxTickers() {
  const json = await fetchJson('https://www.okx.com/api/v5/market/tickers?instType=SWAP');
  const map = new Map();
  for (const row of (json?.data || [])) {
    if (!row.instId?.endsWith('-USDT-SWAP')) continue;
    const base = row.instId.replace('-USDT-SWAP', '');
    map.set(base, {
      instId: row.instId,
      base,
      price: Number(row.last) || 0,
      volume24h: Number(row.volCcy24h) * (Number(row.last) || 0),
    });
  }
  return map;
}

export async function loadOkxFunding(base) {
  try {
    const json = await fetchJson(`https://www.okx.com/api/v5/public/funding-rate?instId=${encodeURIComponent(base)}-USDT-SWAP`, 4500);
    const row = json?.data?.[0];
    return row ? Number(row.fundingRate) || 0 : null;
  } catch {
    return null;
  }
}

export function fmtUsd(x, decimals = 2) {
  if (!Number.isFinite(x)) return '—';
  const abs = Math.abs(x);
  const sign = x < 0 ? '-' : '';
  if (abs >= 1e9) return `${sign}$${(abs / 1e9).toFixed(2)}B`;
  if (abs >= 1e6) return `${sign}$${(abs / 1e6).toFixed(2)}M`;
  if (abs >= 1000) return `${sign}$${abs.toLocaleString('en-US', { minimumFractionDigits: decimals, maximumFractionDigits: decimals })}`;
  if (abs >= 1) return `${sign}$${abs.toFixed(decimals)}`;
  if (abs >= 0.01) return `${sign}$${abs.toFixed(4)}`;
  return `${sign}$${abs.toFixed(6)}`;
}

export function fmtPrice(x) {
  if (!Number.isFinite(x) || x <= 0) return '—';
  if (x >= 1000) return `$${x.toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
  if (x >= 1) return `$${x.toFixed(3)}`;
  if (x >= 0.001) return `$${x.toFixed(5)}`;
  return `$${x.toFixed(8)}`;
}

export function fmtPct(x, decimals = 2) {
  if (!Number.isFinite(x)) return '—';
  const sign = x > 0 ? '+' : '';
  return `${sign}${x.toFixed(decimals)}%`;
}
