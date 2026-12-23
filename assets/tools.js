import { calcClmmIL, calcFundingArb, calcPerpTrade, calcPositionSize, findBestVenueArb } from './math.js';
import { fetchRelayQuote, fmtPct, fmtPrice, fmtUsd, loadBybitTickers, loadHyperliquidTickers, loadOkxFunding, loadOkxTickers } from './live.js';

const $ = (id) => document.getElementById(id);
const setTxt = (id, v) => { const el = $(id); if (el) el.textContent = v; };
const setCls = (id, cls) => { const el = $(id); if (el) el.className = cls; };

async function initTickerStrip() {
  const strip = $('ticker-strip');
  if (!strip) return;
  try {
    const bybit = await loadBybitTickers();
    const syms = ['BTC', 'ETH', 'SOL', 'XRP', 'DOGE', 'SUI', 'AVAX', 'LINK'];
    const html = [];
    for (const sym of syms) {
      const r = bybit.get(sym);
      if (!r) continue;
      const apr = r.funding8h * 3 * 365 * 100;
      const cls = r.funding8h >= 0 ? 'pos' : 'neg';
      html.push(`<a class="ticker-pill" href="/funding/${sym.toLowerCase()}-usdt/">${sym} ${fmtPrice(r.price)} <span class="${cls}">${fmtPct(apr, 1)} APR</span></a>`);
    }
    if (html.length) strip.innerHTML = html.join('');
    const badge = $('feed-status');
    if (badge) badge.textContent = 'LIVE: Bybit v5';
  } catch {
    // Snapshot remains visible
  }
}

function initLiquidationCalc() {
  const root = $('liq-tool');
  if (!root) return;
  const coinSym = root.dataset.sym || 'BTC';
  const defaultMmr = Number(root.dataset.mmr || 0.005);
  let side = 'long';

  const params = new URLSearchParams(window.location.search);
  if (params.get('side') === 'short') side = 'short';
  if (params.get('lev') && $('liq-lev')) $('liq-lev').value = params.get('lev');
  if (params.get('entry') && $('liq-entry')) $('liq-entry').value = params.get('entry');
  if (params.get('margin') && $('liq-margin')) $('liq-margin').value = params.get('margin');

  const btnLong = $('btn-long');
  const btnShort = $('btn-short');
  const syncSideButtons = () => {
    btnLong?.classList.toggle('active-long', side === 'long');
    btnShort?.classList.toggle('active-short', side === 'short');
  };
  btnLong?.addEventListener('click', () => { side = 'long'; syncSideButtons(); compute(); });
  btnShort?.addEventListener('click', () => { side = 'short'; syncSideButtons(); compute(); });
  syncSideButtons();

  const compute = () => {
    const entry = Number($('liq-entry')?.value) || 1;
    const exit = Number($('liq-exit')?.value) || entry;
    const leverage = Number($('liq-lev')?.value) || 10;
    const margin = Number($('liq-margin')?.value) || 1000;
    const marginMode = $('liq-mode')?.value || 'isolated';
    const orderType = $('liq-order')?.value || 'taker';
    const exchange = $('liq-ex')?.value || 'bybit';
    const fundingPct = Number($('liq-fund')?.value) || 0;
    const hoursHeld = Number($('liq-hours')?.value) || 24;
    const makerFeeBps = exchange === 'hyperliquid' ? 1.5 : 2.0;
    const takerFeeBps = exchange === 'bybit' ? 5.5 : (exchange === 'hyperliquid' ? 4.5 : 5.0);

    const r = calcPerpTrade({
      side, entry, exit, leverage, margin, marginMode,
      mmr: defaultMmr, makerFeeBps, takerFeeBps,
      fundingRate8h: fundingPct / 100, hoursHeld, orderType,
      walletBalance: margin * 2,
    });

    setTxt('out-liq', fmtPrice(r.liqPrice));
    setTxt('out-dist', `${fmtPct(Math.abs(r.distToLiqPct), 2)} move`);
    setTxt('out-net', fmtUsd(r.netPnl));
    setCls('out-net', `val ${r.netPnl >= 0 ? 'pos' : 'neg'}`);
    setTxt('out-roe', `ROE ${fmtPct(r.roePct, 2)}`);
    setTxt('out-fees', fmtUsd(r.totalFees));
    setTxt('out-fund', fmtUsd(r.fundingPnl));
    setTxt('out-be', fmtPrice(r.breakevenPrice));
    setTxt('out-notional', fmtUsd(r.notional));
    setTxt('out-mmr', `${(defaultMmr * 100).toFixed(2)}% MMR (${fmtUsd(r.maintMargin)})`);

    // Leverage sensitivity table
    const tbody = $('liq-lev-body');
    if (tbody) {
      const levs = [2, 3, 5, 10, 20, 50];
      tbody.innerHTML = levs.map((lv) => {
        const row = calcPerpTrade({ side, entry, exit, leverage: lv, margin, marginMode: 'isolated', mmr: defaultMmr, makerFeeBps, takerFeeBps, fundingRate8h: fundingPct / 100, hoursHeld, orderType });
        return `<tr>
          <td class="num"><strong>${lv}×</strong></td>
          <td class="num">${fmtUsd(row.notional, 0)}</td>
          <td class="num">${fmtPrice(row.liqPrice)}</td>
          <td class="num warn">${Math.abs(row.distToLiqPct).toFixed(2)}%</td>
          <td class="num">${fmtUsd(row.totalFees)}</td>
          <td class="num ${row.netPnl >= 0 ? 'pos' : 'neg'}">${fmtUsd(row.netPnl)}</td>
        </tr>`;
      }).join('');
    }
  };

  root.querySelectorAll('input, select').forEach((el) => el.addEventListener('input', compute));
  compute();

  // Pull live price & funding rate from Bybit (fallback to Hyperliquid if missing)
  Promise.all([
    loadBybitTickers().catch(() => new Map()),
    loadHyperliquidTickers().catch(() => new Map()),
  ]).then(([bybitMap, hlMap]) => {
    const t = bybitMap.get(coinSym) || hlMap.get(coinSym);
    if (!t) return;
    if ($('liq-entry') && !params.get('entry')) $('liq-entry').value = String(t.price);
    if ($('liq-exit') && !params.get('exit')) {
      const mult = side === 'long' ? 1.05 : 0.95;
      $('liq-exit').value = String(Number((t.price * mult).toPrecision(5)));
    }
    if ($('liq-fund')) $('liq-fund').value = (t.funding8h * 100).toFixed(4);
    const chg = Number.isFinite(t.change24hPct) ? ` (${fmtPct(t.change24hPct, 2)} 24h)` : '';
    setTxt('live-coin-price', `${fmtPrice(t.price)}${chg}`);
    setTxt('feed-status', bybitMap.has(coinSym) ? 'LIVE: Bybit v5' : 'LIVE: Hyperliquid');
    compute();
  }).catch(() => {});
}

function initFundingScanner() {
  const root = $('funding-tool');
  if (!root) return;
  const focusCoin = root.dataset.sym || '';

  const renderArbBox = (bybitRate8h, okxRate8h) => {
    const cap = Number($('arb-cap')?.value) || 10000;
    const lev = Number($('arb-lev')?.value) || 2;
    const r = calcFundingArb({ bybitRate8h, okxRate8h, capital: cap, leverage: lev });
    setTxt('arb-apr', fmtPct(r.annualizedAprPct, 2));
    setCls('arb-apr', `val ${r.annualizedAprPct > 5 ? 'pos' : 'warn'}`);
    setTxt('arb-spread', `${r.spreadBps8h.toFixed(2)} bps / 8h`);
    setTxt('arb-legs', `Short ${r.shortVenue} · Long ${r.longVenue}`);
    setTxt('arb-daily', fmtUsd(r.incomePerDay));
    setTxt('arb-fee', fmtUsd(r.roundTripFee));
    setTxt('arb-be', Number.isFinite(r.breakevenDays) ? `${r.breakevenDays.toFixed(1)} days` : '∞');
    setTxt('arb-30d', fmtUsd(r.net30d));
    setCls('arb-30d', `val ${r.net30d >= 0 ? 'pos' : 'neg'}`);
  };

  const bIn = $('arb-bybit');
  const oIn = $('arb-okx');
  const updateBox = () => {
    renderArbBox((Number(bIn?.value) || 0) / 100, (Number(oIn?.value) || 0) / 100);
  };
  root.querySelectorAll('input').forEach((el) => el.addEventListener('input', updateBox));
  updateBox();

  Promise.all([
    loadBybitTickers().catch(() => new Map()),
    loadOkxTickers().catch(() => new Map()),
    loadHyperliquidTickers().catch(() => new Map()),
  ]).then(async ([bybitMap, okxMap, hlMap]) => {
    if (focusCoin && (bybitMap.has(focusCoin) || hlMap.has(focusCoin))) {
      const b = bybitMap.get(focusCoin);
      const h = hlMap.get(focusCoin);
      const okxF = okxMap.has(focusCoin) ? await loadOkxFunding(focusCoin) : null;
      if (bIn && b) bIn.value = (b.funding8h * 100).toFixed(4);
      if (oIn) {
        if (okxF !== null) oIn.value = (okxF * 100).toFixed(4);
        else if (h) oIn.value = (h.funding8h * 100).toFixed(4);
      }
      updateBox();
    }

    const activeBadge = [
      bybitMap.size ? 'Bybit' : null,
      hlMap.size ? 'HL' : null,
      okxMap.size ? 'OKX' : null,
    ].filter(Boolean).join(' + ');
    if (activeBadge) setTxt('feed-status', `LIVE: ${activeBadge}`);

    const fundingSyms = new Set((root.dataset.fundingSyms || '').split(',').filter(Boolean));
    const renderRows = (tbodyId, candidates) => {
      const tbody = $(tbodyId);
      if (!tbody) return;
      tbody.innerHTML = candidates.map((r) => {
        const bCls = (r.bybit8h ?? 0) >= 0 ? 'pos' : 'neg';
        const hCls = (r.hl8h ?? 0) >= 0 ? 'pos' : 'neg';
        const be = Number.isFinite(r.arb?.breakevenDays) ? `${r.arb.breakevenDays.toFixed(1)}d` : '—';
        const symCell = fundingSyms.has(r.base)
          ? `<a href="/funding/${r.base.toLowerCase()}-usdt/"><strong>${r.base}</strong></a>`
          : `<strong>${r.base}</strong>`;
        return `<tr>
          <td>${symCell}</td>
          <td class="num">${fmtPrice(r.price)}</td>
          <td class="num ${r.bybit8h !== null ? bCls : 'muted'}">${r.bybit8h !== null ? fmtPct(r.bybit8h * 100, 4) : '—'}</td>
          <td class="num ${r.hl8h !== null ? hCls : 'muted'}">${r.hl8h !== null ? fmtPct(r.hl8h * 100, 4) : '—'}</td>
          <td class="num">${r.okx8h !== null ? fmtPct(r.okx8h * 100, 4) : '—'}</td>
          <td class="num">${r.arb ? `${r.arb.spreadBps8h.toFixed(2)} bps` : '—'}</td>
          <td class="num ${r.arb && r.arb.annualizedAprPct > 10 ? 'pos' : 'warn'}">${r.arb ? fmtPct(r.arb.annualizedAprPct, 1) : '—'}</td>
          <td class="num">${be}</td>
          <td class="num">${r.arb ? `${r.arb.longVenue} → ${r.arb.shortVenue}` : '—'}</td>
        </tr>`;
      }).join('');
    };

    const needStd = $('funding-body');
    const needHl = $('hl-funding-body');
    if (!needStd && !needHl) return;

    const allSyms = new Set([...bybitMap.keys(), ...hlMap.keys()]);
    const pre = [];
    for (const sym of allSyms) {
      const b = bybitMap.get(sym) || null;
      const h = hlMap.get(sym) || null;
      const vol = Math.max(b?.volume24h || 0, h?.volume24h || 0);
      if (vol < 2_000_000) continue;
      if (!b && !h) continue;
      const roughSpread = (b && h) ? Math.abs(b.funding8h - h.funding8h) : Math.abs((b || h).funding8h);
      pre.push({ base: sym, b, h, oTicker: okxMap.get(sym) || null, roughSpread });
    }
    pre.sort((a, b) => b.roughSpread - a.roughSpread);
    const shortlist = pre.slice(0, 30);

    const okxRates = new Map();
    await Promise.all(
      shortlist.slice(0, 14).filter((r) => r.oTicker).map(async (r) => {
        const f = await loadOkxFunding(r.base);
        if (f !== null) okxRates.set(r.base, f);
      })
    );

    const cap = Number($('arb-cap')?.value) || 10000;
    const lev = Number($('arb-lev')?.value) || 2;
    const enriched = shortlist.map((r) => {
      const quotes = {};
      if (r.b) quotes.bybit = r.b.funding8h;
      if (r.h) quotes.hyperliquid = r.h.funding8h;
      if (okxRates.has(r.base)) quotes.okx = okxRates.get(r.base);
      const arb = findBestVenueArb(quotes, { capital: cap, leverage: lev });
      return {
        base: r.base,
        price: r.h?.price || r.b?.price || 0,
        bybit8h: r.b?.funding8h ?? null,
        hl8h: r.h?.funding8h ?? null,
        okx8h: okxRates.has(r.base) ? okxRates.get(r.base) : null,
        arb,
      };
    });

    enriched.sort((a, b) => (b.arb?.annualizedAprPct || 0) - (a.arb?.annualizedAprPct || 0));
    if (needStd) renderRows('funding-body', enriched);
    if (needHl) {
      const hlOnly = enriched.filter((r) => r.hl8h !== null && (r.bybit8h !== null || r.okx8h !== null));
      renderRows('hl-funding-body', hlOnly);
    }
  }).catch(() => {});
}

function drawClmmChart(canvas, p0, pMin, pMax, capital, feeAprPct, days) {
  if (!canvas) return;
  const ctx = canvas.getContext('2d');
  const dpr = window.devicePixelRatio || 1;
  const w = canvas.clientWidth || 640;
  const h = canvas.clientHeight || 240;
  canvas.width = w * dpr;
  canvas.height = h * dpr;
  ctx.scale(dpr, dpr);
  ctx.clearRect(0, 0, w, h);

  const lo = Math.max(p0 * 0.4, pMin * 0.78);
  const hi = Math.max(lo * 1.2, pMax * 1.22);
  const steps = 80;
  const pts = [];
  let minY = Infinity, maxY = -Infinity;
  for (let i = 0; i <= steps; i++) {
    const px = lo + ((hi - lo) * i) / steps;
    const r = calcClmmIL({ p0, pMin, pMax, pNow: px, capital, feeAprPct, days });
    pts.push({ px, lp: r.lpValue, net: r.netValue, hodl: r.hodlValue });
    minY = Math.min(minY, r.lpValue, r.hodlValue);
    maxY = Math.max(maxY, r.netValue, r.hodlValue);
  }
  const padL = 56, padR = 16, padT = 18, padB = 28;
  const xOf = (px) => padL + ((px - lo) / (hi - lo)) * (w - padL - padR);
  const yOf = (val) => h - padB - ((val - minY) / Math.max(1, maxY - minY)) * (h - padT - padB);

  // Range band
  ctx.fillStyle = 'rgba(56, 189, 248, 0.08)';
  const rx1 = Math.max(padL, xOf(pMin));
  const rx2 = Math.min(w - padR, xOf(pMax));
  if (rx2 > rx1) ctx.fillRect(rx1, padT, rx2 - rx1, h - padT - padB);

  const drawLine = (key, color, dash = []) => {
    ctx.beginPath();
    ctx.setLineDash(dash);
    ctx.strokeStyle = color;
    ctx.lineWidth = 2;
    pts.forEach((pt, idx) => {
      const x = xOf(pt.px), y = yOf(pt[key]);
      if (idx === 0) ctx.moveTo(x, y); else ctx.lineTo(x, y);
    });
    ctx.stroke();
    ctx.setLineDash([]);
  };
  drawLine('hodl', '#8fa0ba', [5, 5]);
  drawLine('lp', '#f43f5e');
  drawLine('net', '#22c55e');

  ctx.fillStyle = '#8fa0ba';
  ctx.font = '11px ui-monospace, monospace';
  ctx.fillText(`$${Math.round(maxY).toLocaleString()}`, 6, padT + 6);
  ctx.fillText(`$${Math.round(minY).toLocaleString()}`, 6, h - padB);
  ctx.fillText(fmtPrice(lo), padL, h - 8);
  ctx.fillText(fmtPrice(hi), w - padR - 58, h - 8);
  ctx.fillStyle = '#22c55e'; ctx.fillText('— LP + Fees', padL + 8, 13);
  ctx.fillStyle = '#f43f5e'; ctx.fillText('— LP (no fees)', padL + 100, 13);
  ctx.fillStyle = '#8fa0ba'; ctx.fillText('-- HODL', padL + 206, 13);
}

function initClmmCalc() {
  const root = $('clmm-tool');
  if (!root) return;
  const compute = () => {
    const p0 = Number($('clmm-p0')?.value) || 3400;
    const pMin = Number($('clmm-min')?.value) || p0 * 0.8;
    const pMax = Number($('clmm-max')?.value) || p0 * 1.25;
    const pNow = Number($('clmm-now')?.value) || p0;
    const capital = Number($('clmm-cap')?.value) || 10000;
    const feeAprPct = Number($('clmm-apr')?.value) || 40;
    const days = Number($('clmm-days')?.value) || 30;
    const r = calcClmmIL({ p0, pMin, pMax, pNow, capital, feeAprPct, days });
    setTxt('out-clmm-il', `${r.ilPct.toFixed(2)}%`);
    setCls('out-clmm-il', `val ${r.ilPct < -0.01 ? 'neg' : 'pos'}`);
    setTxt('out-clmm-il-usd', fmtUsd(r.ilUsd));
    setTxt('out-clmm-lp', fmtUsd(r.lpValue));
    setTxt('out-clmm-hodl', fmtUsd(r.hodlValue));
    setTxt('out-clmm-fees', fmtUsd(r.feeEarned));
    setTxt('out-clmm-net', fmtUsd(r.netValue));
    setTxt('out-clmm-net-diff', `vs HODL: ${fmtUsd(r.netVsHodl)}`);
    setCls('out-clmm-net', `val ${r.netVsHodl >= 0 ? 'pos' : 'neg'}`);
    setTxt('out-clmm-eff', `${r.efficiencyMult.toFixed(2)}×`);
    setTxt('out-clmm-range', r.inRange ? 'In Range (earning fees)' : 'Out of Range (single-asset)');
    setCls('out-clmm-range', `sub ${r.inRange ? 'pos' : 'warn'}`);
    drawClmmChart($('clmm-canvas'), p0, pMin, pMax, capital, feeAprPct, days);
  };
  root.querySelectorAll('input').forEach((el) => el.addEventListener('input', compute));
  compute();
}

function drawMcChart(canvas, curves, equity) {
  if (!canvas || !curves.length) return;
  const ctx = canvas.getContext('2d');
  const dpr = window.devicePixelRatio || 1;
  const w = canvas.clientWidth || 640;
  const h = canvas.clientHeight || 240;
  canvas.width = w * dpr;
  canvas.height = h * dpr;
  ctx.scale(dpr, dpr);
  ctx.clearRect(0, 0, w, h);

  let minY = Infinity, maxY = -Infinity;
  for (const c of curves) for (const v of c) { minY = Math.min(minY, v); maxY = Math.max(maxY, v); }
  const n = curves[0].length - 1;
  const padL = 56, padR = 14, padT = 16, padB = 26;
  const xOf = (i) => padL + (i / n) * (w - padL - padR);
  const yOf = (v) => h - padB - ((v - minY) / Math.max(1, maxY - minY)) * (h - padT - padB);

  // Baseline
  ctx.strokeStyle = 'rgba(255,255,255,0.22)';
  ctx.setLineDash([4, 4]);
  ctx.beginPath();
  ctx.moveTo(padL, yOf(equity));
  ctx.lineTo(w - padR, yOf(equity));
  ctx.stroke();
  ctx.setLineDash([]);

  for (const c of curves) {
    const final = c[c.length - 1];
    ctx.strokeStyle = final >= equity ? 'rgba(34, 197, 94, 0.45)' : 'rgba(244, 63, 94, 0.45)';
    ctx.lineWidth = 1.4;
    ctx.beginPath();
    c.forEach((v, i) => {
      if (i === 0) ctx.moveTo(xOf(i), yOf(v)); else ctx.lineTo(xOf(i), yOf(v));
    });
    ctx.stroke();
  }
  ctx.fillStyle = '#8fa0ba';
  ctx.font = '11px ui-monospace, monospace';
  ctx.fillText(`$${Math.round(maxY).toLocaleString()}`, 6, padT + 6);
  ctx.fillText(`$${Math.round(minY).toLocaleString()}`, 6, h - padB);
  ctx.fillText('Trade 0', padL, h - 8);
  ctx.fillText(`Trade ${n}`, w - padR - 56, h - 8);
}

function initPositionSizer() {
  const root = $('pos-tool');
  if (!root) return;
  const compute = () => {
    const r = calcPositionSize({
      equity: Number($('pos-eq')?.value) || 5000,
      riskPct: Number($('pos-risk')?.value) || 1.5,
      entry: Number($('pos-entry')?.value) || 95000,
      stop: Number($('pos-stop')?.value) || 92500,
      target: Number($('pos-target')?.value) || 102000,
      winRatePct: Number($('pos-wr')?.value) || 45,
      feeBpsRoundTrip: Number($('pos-fee')?.value) || 11,
    });
    setTxt('out-pos-notional', fmtUsd(r.notional));
    setTxt('out-pos-lev', `Effective leverage: ${r.effLeverage.toFixed(2)}×`);
    setTxt('out-pos-risk', fmtUsd(r.riskUsd));
    setTxt('out-pos-stop', `Stop distance: ${r.stopPct.toFixed(2)}%`);
    setTxt('out-pos-rr', `${r.rrRatio.toFixed(2)} R`);
    setTxt('out-pos-exp', `Expectancy: ${r.expectancyR >= 0 ? '+' : ''}${r.expectancyR.toFixed(2)} R/trade`);
    setTxt('out-pos-kelly', `${r.kellyHalfPct.toFixed(2)}%`);
    setTxt('out-pos-kelly-full', `Full Kelly: ${r.kellyFullPct.toFixed(2)}%`);
    setTxt('out-mc-med', fmtUsd(r.mcMedian));
    setTxt('out-mc-range', `p5 ${fmtUsd(r.mcP5, 0)} — p95 ${fmtUsd(r.mcP95, 0)}`);
    setTxt('out-mc-dd', `${r.mcP95DdPct.toFixed(1)}%`);
    setTxt('out-mc-ruin', `P(DD ≥ 50%): ${r.probDd50Pct.toFixed(1)}%`);
    setCls('out-mc-ruin', `sub ${r.probDd50Pct > 10 ? 'neg' : 'pos'}`);
    drawMcChart($('mc-canvas'), r.sampleCurves, Number($('pos-eq')?.value) || 5000);
  };
  root.querySelectorAll('input').forEach((el) => el.addEventListener('input', compute));
  compute();
}

function toAtomic(amountStr, decimals) {
  const clean = String(amountStr || '').trim();
  if (!/^\d*(?:\.\d*)?$/.test(clean) || clean === '' || clean === '.') return null;
  const [wholeRaw = '0', fracRaw = ''] = clean.split('.');
  const whole = wholeRaw || '0';
  const frac = fracRaw.slice(0, decimals).padEnd(decimals, '0');
  const val = BigInt(whole) * (10n ** BigInt(decimals)) + BigInt(frac || '0');
  return val > 0n ? val.toString() : null;
}

function initSwapBridge() {
  const root = $('swap-tool');
  if (!root) return;
  let chains;
  try { chains = JSON.parse(root.dataset.chains || '{}'); } catch { return; }
  const apiUrl = root.dataset.relayApi || 'https://api.relay.link/quote/v2';
  const feeRecipient = root.dataset.feeRecipient || '';
  const feeBps = Number(root.dataset.feeBps || 30);
  const PLACEHOLDER_USER = '0x04C47BACa7ffb1678ac27a5D1D1f21277851eAf0';

  const fromChainEl = $('swap-from-chain');
  const toChainEl = $('swap-to-chain');
  const fromTokEl = $('swap-from-token');
  const toTokEl = $('swap-to-token');
  const amtEl = $('swap-amount');
  const connectBtn = $('swap-connect-btn');
  const execBtn = $('swap-exec-btn');
  const statusEl = $('swap-status');

  let connectedAccount = null;
  let lastQuote = null;
  let quoteSeq = 0;

  const setStatus = (msg, cls = 'muted') => {
    if (!statusEl) return;
    statusEl.className = `swap-status ${cls}`;
    statusEl.textContent = msg;
  };

  const populateTokens = (chainSel, tokSel, preferred) => {
    if (!chainSel || !tokSel) return;
    const ch = chains[chainSel.value];
    if (!ch) return;
    const cur = preferred || tokSel.value;
    const keys = Object.keys(ch.tokens || {});
    tokSel.innerHTML = keys.map((k) => `<option value="${k}">${k}</option>`).join('');
    if (keys.includes(cur)) tokSel.value = cur;
  };

  populateTokens(fromChainEl, fromTokEl, root.dataset.fromToken);
  populateTokens(toChainEl, toTokEl, root.dataset.toToken);

  const requestQuote = async () => {
    const seq = ++quoteSeq;
    const fromCh = chains[fromChainEl?.value];
    const toCh = chains[toChainEl?.value];
    const fromTok = fromCh?.tokens?.[fromTokEl?.value];
    const toTok = toCh?.tokens?.[toTokEl?.value];
    if (!fromCh || !toCh || !fromTok || !toTok) return;
    if (fromCh.id === toCh.id && fromTok.address === toTok.address) {
      lastQuote = null;
      setTxt('swap-out', '—');
      setStatus('Select different source and destination chain or token.', 'warn');
      if (execBtn) execBtn.disabled = true;
      return;
    }
    const atomic = toAtomic(amtEl?.value, fromTok.decimals);
    if (!atomic) {
      lastQuote = null;
      setTxt('swap-out', '—');
      setStatus('Enter a valid amount greater than 0.', 'warn');
      if (execBtn) execBtn.disabled = true;
      return;
    }

    setStatus('Fetching live Relay Protocol quote…', 'muted');
    if (execBtn) execBtn.disabled = true;
    try {
      const q = await fetchRelayQuote({
        apiUrl,
        user: connectedAccount || PLACEHOLDER_USER,
        originChainId: fromCh.id,
        destinationChainId: toCh.id,
        originCurrency: fromTok.address,
        destinationCurrency: toTok.address,
        amountAtomic: atomic,
        feeRecipient,
        feeBps,
      });
      if (seq !== quoteSeq) return;
      lastQuote = q;
      const outFmt = q?.details?.currencyOut?.amountFormatted;
      const outUsd = q?.details?.currencyOut?.amountUsd;
      const inUsd = q?.details?.currencyIn?.amountUsd;
      const eta = q?.details?.timeEstimate;
      const gasUsd = Number(q?.fees?.gas?.amountUsd || 0);
      const relayerUsd = Number(q?.fees?.relayer?.amountUsd || 0);
      const appFeeUsd = Number(q?.fees?.app?.amountUsd || 0);
      const appFeeFmt = q?.fees?.app?.amountFormatted;
      const appFeeSym = q?.fees?.app?.currency?.symbol || '';

      setTxt('swap-out', outFmt ? `${Number(outFmt).toFixed(toTok.decimals === 6 ? 4 : 6)} ${toTok.symbol}` : '—');
      setTxt('swap-out-usd', outUsd ? `≈ $${Number(outUsd).toFixed(2)}` : '—');
      setTxt('swap-in-usd', inUsd ? `Input ≈ $${Number(inUsd).toFixed(2)}` : '—');
      setTxt('swap-eta', Number.isFinite(eta) ? `~${Math.max(1, Math.round(eta))} sec` : '—');
      setTxt('swap-gas', `$${(gasUsd + relayerUsd).toFixed(3)}`);
      setTxt('swap-app-fee', appFeeFmt ? `${appFeeFmt} ${appFeeSym} ($${appFeeUsd.toFixed(2)})` : `${(feeBps / 100).toFixed(2)}%`);
      setTxt('swap-steps-count', `${(q?.steps || []).length} tx step${(q?.steps || []).length === 1 ? '' : 's'}`);
      setStatus(
        connectedAccount
          ? `Ready to execute from ${connectedAccount.slice(0, 6)}…${connectedAccount.slice(-4)} (${(q?.steps || []).length} wallet confirmations).`
          : 'Live quote ready. Connect a wallet to execute non-custodially.',
        'pos'
      );
      if (execBtn) execBtn.disabled = !connectedAccount || !(q?.steps?.length);
      setTxt('feed-status', 'LIVE: Relay v2');
    } catch (e) {
      if (seq !== quoteSeq) return;
      lastQuote = null;
      setTxt('swap-out', '—');
      setStatus(`Quote error: ${e.message || 'Unable to fetch quote'}`, 'neg');
      if (execBtn) execBtn.disabled = true;
    }
  };

  let debounce;
  const scheduleQuote = () => {
    clearTimeout(debounce);
    debounce = setTimeout(requestQuote, 350);
  };

  fromChainEl?.addEventListener('change', () => { populateTokens(fromChainEl, fromTokEl); scheduleQuote(); });
  toChainEl?.addEventListener('change', () => { populateTokens(toChainEl, toTokEl); scheduleQuote(); });
  fromTokEl?.addEventListener('change', scheduleQuote);
  toTokEl?.addEventListener('change', scheduleQuote);
  amtEl?.addEventListener('input', scheduleQuote);

  connectBtn?.addEventListener('click', async () => {
    if (!window.ethereum) {
      setStatus('No browser wallet detected. Install MetaMask, Rabby, or Coinbase Wallet.', 'warn');
      return;
    }
    try {
      const accounts = await window.ethereum.request({ method: 'eth_requestAccounts' });
      connectedAccount = accounts?.[0] || null;
      if (connectedAccount) {
        connectBtn.textContent = `${connectedAccount.slice(0, 6)}…${connectedAccount.slice(-4)}`;
        await requestQuote();
      }
    } catch (e) {
      setStatus(`Wallet connection cancelled: ${e.message || e}`, 'warn');
    }
  });

  execBtn?.addEventListener('click', async () => {
    if (!window.ethereum || !connectedAccount || !lastQuote?.steps?.length) return;
    execBtn.disabled = true;
    try {
      const fromCh = chains[fromChainEl.value];
      const targetHex = `0x${Number(fromCh.id).toString(16)}`;
      try {
        await window.ethereum.request({ method: 'wallet_switchEthereumChain', params: [{ chainId: targetHex }] });
      } catch (swErr) {
        setStatus(`Please switch your wallet to ${fromCh.name} (chainId ${fromCh.id}) and retry.`, 'warn');
        execBtn.disabled = false;
        return;
      }
      await requestQuote();
      if (!lastQuote?.steps?.length) return;

      const hashes = [];
      for (const step of lastQuote.steps) {
        for (const item of (step.items || [])) {
          if (step.kind !== 'transaction' || !item?.data) continue;
          setStatus(`Confirm "${step.action || step.id}" in your wallet…`, 'warn');
          const txParams = {
            from: connectedAccount,
            to: item.data.to,
            data: item.data.data || '0x',
            value: item.data.value ? (String(item.data.value).startsWith('0x') ? item.data.value : `0x${BigInt(item.data.value).toString(16)}`) : '0x0',
          };
          const hash = await window.ethereum.request({ method: 'eth_sendTransaction', params: [txParams] });
          hashes.push(hash);
        }
      }
      if (hashes.length) {
        const lastHash = hashes[hashes.length - 1];
        const link = fromCh.explorer ? `${fromCh.explorer}${lastHash}` : '';
        statusEl.className = 'swap-status pos';
        statusEl.innerHTML = link
          ? `Submitted ${hashes.length} transaction(s). Latest: <a href="${link}" target="_blank" rel="noopener noreferrer">${lastHash.slice(0, 10)}…${lastHash.slice(-6)}</a>`
          : `Submitted ${hashes.length} transaction(s): ${lastHash}`;
      }
    } catch (e) {
      setStatus(`Execution failed/cancelled: ${e.message || e}`, 'neg');
    } finally {
      execBtn.disabled = false;
    }
  });

  requestQuote();
}

function initBridgeFeeComparator() {
  const root = $('bridge-comp-tool');
  if (!root) return;
  let chains;
  try { chains = JSON.parse(root.dataset.chains || '{}'); } catch { return; }
  const apiUrl = root.dataset.relayApi || 'https://api.relay.link/quote/v2';
  const feeRecipient = root.dataset.feeRecipient || '';
  const feeBps = Number(root.dataset.feeBps || 30);
  const PLACEHOLDER_USER = '0x04C47BACa7ffb1678ac27a5D1D1f21277851eAf0';
  const amtInput = $('comp-usd');
  const tbody = $('comp-body');
  if (!tbody) return;

  const routes = [
    { slug: 'base-usdc-to-arbitrum-usdc', label: 'Base USDC → Arbitrum USDC', fromChain: 8453, fromTok: 'USDC', toChain: 42161, toTok: 'USDC' },
    { slug: 'polygon-usdc-to-arbitrum-usdc', label: 'Polygon USDC → Arbitrum USDC', fromChain: 137, fromTok: 'USDC', toChain: 42161, toTok: 'USDC' },
    { slug: 'optimism-usdc-to-arbitrum-usdc', label: 'Optimism USDC → Arbitrum USDC', fromChain: 10, fromTok: 'USDC', toChain: 42161, toTok: 'USDC' },
    { slug: 'ethereum-usdc-to-arbitrum-usdc', label: 'Ethereum USDC → Arbitrum USDC', fromChain: 1, fromTok: 'USDC', toChain: 42161, toTok: 'USDC' },
    { slug: 'base-usdc-to-hyperevm-hype', label: 'Base USDC → HyperEVM HYPE', fromChain: 8453, fromTok: 'USDC', toChain: 999, toTok: 'HYPE' },
    { slug: 'arbitrum-usdc-to-base-usdc', label: 'Arbitrum USDC → Base USDC', fromChain: 42161, fromTok: 'USDC', toChain: 8453, toTok: 'USDC' },
  ];

  let runSeq = 0;
  const runCompare = async () => {
    const seq = ++runSeq;
    const usdVal = Number(amtInput?.value) || 500;
    if (!Number.isFinite(usdVal) || usdVal <= 0) return;
    const atomic = toAtomic(String(usdVal), 6);
    if (!atomic) return;
    tbody.innerHTML = routes.map((r) => `<tr><td>${r.label}</td><td colspan="6" class="muted">Fetching live Relay v2 quote…</td></tr>`).join('');

    const results = await Promise.all(routes.map(async (r) => {
      try {
        const fc = chains[r.fromChain]?.tokens?.[r.fromTok];
        const tc = chains[r.toChain]?.tokens?.[r.toTok];
        if (!fc || !tc) return { r, err: 'Unsupported token' };
        const q = await fetchRelayQuote({
          apiUrl,
          user: PLACEHOLDER_USER,
          originChainId: r.fromChain,
          destinationChainId: r.toChain,
          originCurrency: fc.address,
          destinationCurrency: tc.address,
          amountAtomic: atomic,
          feeRecipient,
          feeBps,
        });
        const inUsd = Number(q?.details?.currencyIn?.amountUsd || usdVal);
        const outUsd = Number(q?.details?.currencyOut?.amountUsd || 0);
        const outFmt = Number(q?.details?.currencyOut?.amountFormatted || 0);
        const gasRelayer = Number(q?.fees?.gas?.amountUsd || 0) + Number(q?.fees?.relayer?.amountUsd || 0);
        const appFeeUsd = Number(q?.fees?.app?.amountUsd || 0);
        const totalCostUsd = Math.max(0, inUsd - outUsd);
        const totalCostPct = inUsd > 0 ? (totalCostUsd / inUsd) * 100 : 0;
        const eta = Number(q?.details?.timeEstimate || 0);
        return { r, outFmt, outSym: r.toTok, outUsd, gasRelayer, appFeeUsd, totalCostUsd, totalCostPct, eta };
      } catch (e) {
        return { r, err: e.message || 'Quote unavailable' };
      }
    }));

    if (seq !== runSeq) return;
    tbody.innerHTML = results.map((res) => {
      if (res.err) {
        return `<tr><td><strong>${res.r.label}</strong></td><td colspan="5" class="muted">${res.err}</td><td class="num"><a href="/swap/${res.r.slug}/">Open →</a></td></tr>`;
      }
      return `<tr>
        <td><strong>${res.r.label}</strong></td>
        <td class="num">${res.outFmt.toFixed(res.outSym === 'HYPE' ? 4 : 2)} ${res.outSym}</td>
        <td class="num">$${res.gasRelayer.toFixed(3)}</td>
        <td class="num warn">$${res.appFeeUsd.toFixed(2)}</td>
        <td class="num">$${res.totalCostUsd.toFixed(2)} (${res.totalCostPct.toFixed(2)}%)</td>
        <td class="num pos">~${Math.max(1, Math.round(res.eta))}s</td>
        <td class="num"><a href="/swap/${res.r.slug}/"><strong>Bridge Now →</strong></a></td>
      </tr>`;
    }).join('');
    setTxt('feed-status', 'LIVE: Relay v2');
  };

  let timer;
  amtInput?.addEventListener('input', () => {
    clearTimeout(timer);
    timer = setTimeout(runCompare, 450);
  });
  runCompare();
}

document.addEventListener('DOMContentLoaded', () => {
  initTickerStrip();
  initLiquidationCalc();
  initFundingScanner();
  initClmmCalc();
  initPositionSizer();
  initSwapBridge();
  initBridgeFeeComparator();
});
