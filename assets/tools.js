import { calcClmmIL, calcFundingArb, calcPerpTrade, calcPositionSize } from './math.js';
import { fmtPct, fmtPrice, fmtUsd, loadBybitTickers, loadOkxFunding, loadOkxTickers } from './live.js';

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
    const makerFeeBps = 2.0;
    const takerFeeBps = exchange === 'bybit' ? 5.5 : 5.0;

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

  // Pull live price & funding rate from Bybit
  loadBybitTickers().then((map) => {
    const t = map.get(coinSym);
    if (!t) return;
    if ($('liq-entry') && !params.get('entry')) $('liq-entry').value = String(t.price);
    if ($('liq-exit') && !params.get('exit')) {
      const mult = side === 'long' ? 1.05 : 0.95;
      $('liq-exit').value = String(Number((t.price * mult).toPrecision(5)));
    }
    if ($('liq-fund')) $('liq-fund').value = (t.funding8h * 100).toFixed(4);
    setTxt('live-coin-price', `${fmtPrice(t.price)} (${fmtPct(t.change24hPct, 2)} 24h)`);
    setTxt('feed-status', 'LIVE: Bybit v5');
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

  Promise.all([loadBybitTickers(), loadOkxTickers().catch(() => new Map())]).then(async ([bybitMap, okxMap]) => {
    if (focusCoin && bybitMap.has(focusCoin)) {
      const b = bybitMap.get(focusCoin);
      const okxF = await loadOkxFunding(focusCoin);
      if (bIn) bIn.value = (b.funding8h * 100).toFixed(4);
      if (oIn && okxF !== null) oIn.value = (okxF * 100).toFixed(4);
      setTxt('feed-status', okxF !== null ? 'LIVE: Bybit + OKX' : 'LIVE: Bybit v5');
      updateBox();
    }

    const tbody = $('funding-body');
    if (!tbody) return;
    const rows = Array.from(bybitMap.values())
      .filter((r) => r.volume24h > 2_000_000)
      .sort((a, b) => Math.abs(b.funding8h) - Math.abs(a.funding8h))
      .slice(0, 30);

    // Fetch OKX funding rates for top 10 by abs funding in parallel
    const okxRates = new Map();
    await Promise.all(rows.slice(0, 10).filter((r) => okxMap.has(r.base)).map(async (r) => {
      const f = await loadOkxFunding(r.base);
      if (f !== null) okxRates.set(r.base, f);
    }));

    tbody.innerHTML = rows.map((r) => {
      const apr = r.funding8h * 3 * 365 * 100;
      const okxF = okxRates.has(r.base) ? okxRates.get(r.base) : null;
      const spreadBps = okxF !== null ? Math.abs(r.funding8h - okxF) * 10000 : null;
      const cls = r.funding8h >= 0 ? 'pos' : 'neg';
      return `<tr>
        <td><a href="/funding/${r.base.toLowerCase()}-usdt/"><strong>${r.base}</strong></a></td>
        <td class="num">${fmtPrice(r.price)}</td>
        <td class="num ${cls}">${fmtPct(r.funding8h * 100, 4)}</td>
        <td class="num ${cls}">${fmtPct(apr, 1)}</td>
        <td class="num">${okxF !== null ? fmtPct(okxF * 100, 4) : '—'}</td>
        <td class="num">${spreadBps !== null ? `${spreadBps.toFixed(2)} bps` : '—'}</td>
        <td class="num">${fmtUsd(r.volume24h, 0)}</td>
        <td class="num">${r.funding8h >= 0 ? 'Short Bybit' : 'Long Bybit'}</td>
      </tr>`;
    }).join('');
    setTxt('feed-status', 'LIVE: Bybit + OKX');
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

document.addEventListener('DOMContentLoaded', () => {
  initTickerStrip();
  initLiquidationCalc();
  initFundingScanner();
  initClmmCalc();
  initPositionSizer();
});
