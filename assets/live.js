/**
 * Live browser data client for Bybit v5, OKX v5, Hyperliquid, and Relay Protocol v2.
 * All APIs support CORS directly from GitHub Pages with zero backend and zero API keys.
 */
const cache = new Map();
const TTL_MS = 30_000;

async function fetchJson(url, options = {}, timeoutMs = 7000) {
  const isPost = (options.method || 'GET').toUpperCase() === 'POST';
  const cacheKey = isPost ? `${url}:${options.body || ''}` : url;
  const hit = cache.get(cacheKey);
  if (hit && Date.now() - hit.ts < TTL_MS) return hit.data;
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), timeoutMs);
  try {
    const res = await fetch(url, { ...options, signal: ctrl.signal });
    const data = await res.json().catch(() => null);
    if (!res.ok) throw new Error(data?.message || `HTTP ${res.status}`);
    cache.set(cacheKey, { ts: Date.now(), data });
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
      venue: 'bybit',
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

export async function loadHyperliquidTickers() {
  const json = await fetchJson('https://api.hyperliquid.xyz/info', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ type: 'metaAndAssetCtxs' }),
  });
  const map = new Map();
  const universe = json?.[0]?.universe || [];
  const ctxs = json?.[1] || [];
  for (let i = 0; i < universe.length; i++) {
    const u = universe[i];
    const c = ctxs[i];
    if (!u || !c) continue;
    const price = Number(c.markPx || c.midPx || c.oraclePx) || 0;
    const funding1h = Number(c.funding) || 0;
    map.set(u.name, {
      venue: 'hyperliquid',
      base: u.name,
      price,
      funding1h,
      funding8h: funding1h * 8,
      volume24h: Number(c.dayNtlVlm) || 0,
      openInterestUsd: (Number(c.openInterest) || 0) * price,
      maxLeverage: Number(u.maxLeverage) || 20,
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
      venue: 'okx',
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
    const json = await fetchJson(`https://www.okx.com/api/v5/public/funding-rate?instId=${encodeURIComponent(base)}-USDT-SWAP`, {}, 4500);
    const row = json?.data?.[0];
    return row ? Number(row.fundingRate) || 0 : null;
  } catch {
    return null;
  }
}

export async function fetchRelayQuote({
  apiUrl = 'https://api.relay.link/quote/v2',
  user,
  recipient,
  originChainId,
  destinationChainId,
  originCurrency,
  destinationCurrency,
  amountAtomic,
  feeRecipient,
  feeBps = 30,
}) {
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), 12_000);
  try {
    const payload = {
      user,
      originChainId: Number(originChainId),
      destinationChainId: Number(destinationChainId),
      originCurrency,
      destinationCurrency,
      amount: String(amountAtomic),
      tradeType: 'EXACT_INPUT',
      appFees: feeRecipient ? [{ recipient: feeRecipient, fee: String(feeBps) }] : [],
    };
    if (recipient) payload.recipient = recipient;
    const res = await fetch(apiUrl, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      signal: ctrl.signal,
      body: JSON.stringify(payload),
    });
    const data = await res.json().catch(() => null);
    if (!res.ok) throw new Error(data?.message || `Relay HTTP ${res.status}`);
    return data;
  } finally {
    clearTimeout(timer);
  }
}

export async function scanEvmChainBalance({ rpc, address, usdcAddress, usdcDecimals = 6 }) {
  const cleanAddr = String(address || '').toLowerCase();
  const balData = `0x70a08231000000000000000000000000${cleanAddr.slice(2)}`;
  const rpcCall = async (method, params) => {
    const ctrl = new AbortController();
    const timer = setTimeout(() => ctrl.abort(), 7000);
    try {
      const res = await fetch(rpc, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        signal: ctrl.signal,
        body: JSON.stringify({ jsonrpc: '2.0', method, params, id: 1 }),
      });
      const j = await res.json();
      if (j.error) throw new Error(j.error.message || 'RPC error');
      return j.result;
    } finally {
      clearTimeout(timer);
    }
  };
  try {
    const [natHex, usdcHex] = await Promise.all([
      rpcCall('eth_getBalance', [address, 'latest']),
      usdcAddress ? rpcCall('eth_call', [{ to: usdcAddress, data: balData }, 'latest']).catch(() => '0x0') : Promise.resolve('0x0'),
    ]);
    const native = Number(BigInt(natHex || '0x0')) / 1e18;
    const usdcRaw = usdcHex && usdcHex !== '0x' ? BigInt(usdcHex) : 0n;
    const usdc = Number(usdcRaw) / (10 ** usdcDecimals);
    return { ok: true, native, usdc };
  } catch (e) {
    return { ok: false, error: e.message || 'RPC error', native: 0, usdc: 0 };
  }
}

export async function fetchCowQuote({
  apiBase,
  sellToken,
  buyToken,
  sellAmountAtomic,
  from,
  feeRecipient,
  feeBps = 30,
}) {
  const appDataObj = {
    version: '1.3.0',
    appCode: 'PerpLab',
    metadata: feeRecipient ? { partnerFee: { bps: Number(feeBps), recipient: feeRecipient } } : {},
  };
  const appData = JSON.stringify(appDataObj);
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), 12_000);
  try {
    const res = await fetch(`${apiBase}/quote`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      signal: ctrl.signal,
      body: JSON.stringify({
        sellToken,
        buyToken,
        from,
        kind: 'sell',
        sellAmountBeforeFee: String(sellAmountAtomic),
        appData,
      }),
    });
    const data = await res.json().catch(() => null);
    if (!res.ok) throw new Error(data?.description || data?.errorType || `CoW HTTP ${res.status}`);
    return { ...data, appDataString: appData };
  } finally {
    clearTimeout(timer);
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
