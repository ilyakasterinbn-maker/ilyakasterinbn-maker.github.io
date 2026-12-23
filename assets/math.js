/**
 * Pure quantitative finance math shared by PerpLab browser UI and Node tests.
 * Zero external dependencies.
 */

export function calcPerpTrade({
  side = 'long',
  entry = 95000,
  exit = 100000,
  leverage = 10,
  margin = 1000,
  marginMode = 'isolated',
  mmr = 0.005,
  makerFeeBps = 2.0,
  takerFeeBps = 5.5,
  fundingRate8h = 0.0001,
  hoursHeld = 24,
  orderType = 'taker',
  walletBalance = margin,
}) {
  const isLong = String(side).toLowerCase() === 'long';
  const dir = isLong ? 1 : -1;
  const lev = Math.max(1, Number(leverage) || 1);
  const entryPx = Math.max(1e-12, Number(entry) || 1);
  const exitPx = Math.max(1e-12, Number(exit) || entryPx);
  const initMargin = Math.max(0, Number(margin) || 0);
  const notional = initMargin * lev;
  const qty = notional / entryPx;
  const feeRate = (orderType === 'maker' ? makerFeeBps : takerFeeBps) / 10000;

  const effCollateral = marginMode === 'cross' ? Math.max(initMargin, Number(walletBalance) || initMargin) : initMargin;
  // Approximate exchange liquidation price including entry taker/maker fee + maintenance margin rate (MMR)
  const entryFee = notional * feeRate;
  const exitFee = qty * exitPx * feeRate;
  const maintMargin = notional * mmr;

  // Solve: effCollateral - entryFee + dir * qty * (P_liq - entryPx) = mmr * qty * P_liq
  // => qty * P_liq * (dir - mmr) = dir * notional - (effCollateral - entryFee)
  let liqPrice = 0;
  if (isLong) {
    const denom = qty * (1 - mmr);
    liqPrice = denom > 0 ? Math.max(0, (notional - effCollateral + entryFee) / denom) : 0;
  } else {
    const denom = qty * (1 + mmr);
    liqPrice = denom > 0 ? Math.max(0, (notional + effCollateral - entryFee) / denom) : 0;
  }

  const fundingIntervals = Math.max(0, Number(hoursHeld) || 0) / 8;
  // Positive fundingRate8h: longs pay shorts
  const fundingPnl = -dir * notional * (Number(fundingRate8h) || 0) * fundingIntervals;
  const grossPnl = dir * qty * (exitPx - entryPx);
  const totalFees = entryFee + exitFee;
  const netPnl = grossPnl - totalFees + fundingPnl;
  const roePct = initMargin > 0 ? (netPnl / initMargin) * 100 : 0;
  const distToLiqPct = entryPx > 0 ? ((liqPrice - entryPx) / entryPx) * 100 * dir : 0;

  // Breakeven exit price (gross PnL + fundingPnl = entryFee + exitFee)
  // dir * qty * (P_be - entryPx) + fundingPnl - entryFee - qty * P_be * feeRate = 0
  const beDenom = qty * (dir - feeRate);
  const breakevenPrice = Math.abs(beDenom) > 1e-18
    ? Math.max(0, (dir * notional + entryFee - fundingPnl) / beDenom)
    : entryPx;

  return {
    side: isLong ? 'long' : 'short',
    notional,
    qty,
    initMargin,
    maintMargin,
    liqPrice,
    distToLiqPct,
    entryFee,
    exitFee,
    totalFees,
    fundingIntervals,
    fundingPnl,
    grossPnl,
    netPnl,
    roePct,
    breakevenPrice,
  };
}

export const VENUE_FEES = {
  bybit: { name: 'Bybit', makerBps: 2.0, takerBps: 5.5 },
  okx: { name: 'OKX', makerBps: 2.0, takerBps: 5.0 },
  hyperliquid: { name: 'Hyperliquid', makerBps: 1.5, takerBps: 4.5 },
};

export function calcFundingArb({
  bybitRate8h = 0.00018,
  okxRate8h = 0.00005,
  rateA8h,
  rateB8h,
  venueA = 'bybit',
  venueB = 'okx',
  capital = 10000,
  leverage = 2,
  bybitTakerBps = 5.5,
  okxTakerBps = 5.0,
  takerBpsA,
  takerBpsB,
}) {
  const rA = rateA8h !== undefined ? Number(rateA8h) : Number(bybitRate8h);
  const rB = rateB8h !== undefined ? Number(rateB8h) : Number(okxRate8h);
  const feeA = takerBpsA !== undefined ? Number(takerBpsA) : (rateA8h !== undefined ? (VENUE_FEES[venueA]?.takerBps ?? 5.5) : bybitTakerBps);
  const feeB = takerBpsB !== undefined ? Number(takerBpsB) : (rateB8h !== undefined ? (VENUE_FEES[venueB]?.takerBps ?? 5.0) : okxTakerBps);
  const nameA = rateA8h !== undefined ? (VENUE_FEES[venueA]?.name ?? venueA) : 'Bybit';
  const nameB = rateB8h !== undefined ? (VENUE_FEES[venueB]?.name ?? venueB) : 'OKX';

  const cap = Math.max(0, Number(capital) || 0);
  const lev = Math.max(1, Number(leverage) || 1);
  // Half capital per exchange leg for delta-neutral position
  const legNotional = (cap / 2) * lev;
  const spread8h = rA - rB;
  const absSpread8h = Math.abs(spread8h);
  const shortVenue = spread8h >= 0 ? nameA : nameB;
  const longVenue = spread8h >= 0 ? nameB : nameA;

  const incomePer8h = legNotional * absSpread8h;
  const incomePerDay = incomePer8h * 3;
  const annualizedAprPct = cap > 0 ? ((incomePerDay * 365) / cap) * 100 : 0;

  // Entry + exit on both legs = 2 * legNotional * (feeA + feeB)
  const roundTripFee = 2 * legNotional * ((feeA + feeB) / 10000);
  const breakevenIntervals = incomePer8h > 0 ? roundTripFee / incomePer8h : Infinity;
  const breakevenDays = Number.isFinite(breakevenIntervals) ? breakevenIntervals / 3 : Infinity;
  const net30d = incomePerDay * 30 - roundTripFee;

  return {
    legNotional,
    spread8h,
    absSpread8h,
    spreadBps8h: absSpread8h * 10000,
    shortVenue,
    longVenue,
    incomePer8h,
    incomePerDay,
    annualizedAprPct,
    roundTripFee,
    breakevenHours: Number.isFinite(breakevenIntervals) ? breakevenIntervals * 8 : Infinity,
    breakevenDays,
    net30d,
  };
}

export function findBestVenueArb(quotesByVenue, { capital = 10000, leverage = 2 } = {}) {
  const entries = Object.entries(quotesByVenue || {}).filter(([, q]) => q !== null && q !== undefined && Number.isFinite(Number(q)));
  if (entries.length < 2) return null;
  let best = null;
  for (let i = 0; i < entries.length; i++) {
    for (let j = i + 1; j < entries.length; j++) {
      const [vA, rA] = entries[i];
      const [vB, rB] = entries[j];
      const arb = calcFundingArb({
        rateA8h: Number(rA),
        rateB8h: Number(rB),
        venueA: vA,
        venueB: vB,
        capital,
        leverage,
      });
      if (!best || arb.annualizedAprPct > best.annualizedAprPct) {
        best = { ...arb, venueA: vA, venueB: vB };
      }
    }
  }
  return best;
}

/**
 * Exact Uniswap v3 / Raydium CLMM concentrated liquidity math.
 * Token0 = volatile base asset (e.g. ETH), Token1 = quote stable (USDC).
 */
export function calcClmmIL({
  p0 = 3400,
  pMin = 2720,
  pMax = 4250,
  pNow = 3400,
  capital = 10000,
  feeAprPct = 42,
  days = 30,
}) {
  const s0 = Math.sqrt(Math.max(1e-12, Number(p0)));
  const sa = Math.sqrt(Math.max(1e-12, Math.min(Number(pMin), Number(pMax))));
  const sb = Math.sqrt(Math.max(sa * 1.0001, Math.max(Number(pMin), Number(pMax))));
  const sc = Math.sqrt(Math.max(1e-12, Number(pNow)));
  const cap = Math.max(0, Number(capital) || 0);
  const s0Clamped = Math.min(sb, Math.max(sa, s0));

  // Initial LP value per unit liquidity L: x0 * p0 + y0
  const x0Unit = s0Clamped < sb ? (1 / s0Clamped - 1 / sb) : 0;
  const y0Unit = s0Clamped > sa ? (s0Clamped - sa) : 0;
  const unitVal0 = x0Unit * (s0 * s0) + y0Unit;
  const L = unitVal0 > 0 ? cap / unitVal0 : 0;

  const initToken0 = L * x0Unit;
  const initToken1 = L * y0Unit;

  // Value at pNow for LP vs HODL initial tokens
  const scClamped = Math.min(sb, Math.max(sa, sc));
  const token0Now = L * (scClamped < sb ? (1 / scClamped - 1 / sb) : 0);
  const token1Now = L * (scClamped > sa ? (scClamped - sa) : 0);
  const lpValue = token0Now * pNow + token1Now;
  const hodlValue = initToken0 * pNow + initToken1;

  const ilUsd = lpValue - hodlValue;
  const ilPct = hodlValue > 0 ? (ilUsd / hodlValue) * 100 : 0;
  const inRange = pNow >= sa * sa && pNow <= sb * sb;

  // Capital efficiency multiplier relative to full-range Uniswap v2 (0, infinity)
  const effMult = sb > sa ? 1 / (1 - sa / sb) : 1;

  // Simple fee accrual estimate assuming in-range time (100% if inRange, discounted otherwise)
  const feeEarned = cap * (Math.max(0, Number(feeAprPct) || 0) / 100) * (Math.max(0, Number(days) || 0) / 365);
  const netValue = lpValue + feeEarned;
  const netVsHodl = netValue - hodlValue;

  return {
    L,
    initToken0,
    initToken1,
    token0Now,
    token1Now,
    lpValue,
    hodlValue,
    ilUsd,
    ilPct,
    inRange,
    efficiencyMult: effMult,
    feeEarned,
    netValue,
    netVsHodl,
  };
}

// Deterministic Mulberry32 PRNG for reproducible Monte Carlo simulations
function mulberry32(seed) {
  let a = seed >>> 0;
  return () => {
    a |= 0;
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

export function calcPositionSize({
  equity = 5000,
  riskPct = 1.5,
  entry = 95000,
  stop = 92500,
  target = 102000,
  winRatePct = 45,
  feeBpsRoundTrip = 11,
  trials = 400,
  trades = 100,
  seed = 20261223,
}) {
  const eq = Math.max(0, Number(equity) || 0);
  const rPct = Math.max(0.05, Math.min(25, Number(riskPct) || 1));
  const riskUsd = eq * (rPct / 100);
  const ePx = Math.max(1e-12, Number(entry) || 1);
  const sPx = Math.max(1e-12, Number(stop) || ePx * 0.98);
  const tPx = Math.max(1e-12, Number(target) || ePx * 1.04);
  const stopDist = Math.abs(ePx - sPx);
  const targetDist = Math.abs(tPx - ePx);
  const stopPct = stopDist / ePx;

  const qty = stopDist > 0 ? riskUsd / stopDist : 0;
  const notional = qty * ePx;
  const effLeverage = eq > 0 ? notional / eq : 0;
  const feeUsd = notional * (Math.max(0, Number(feeBpsRoundTrip) || 0) / 10000);

  const rewardUsd = qty * targetDist - feeUsd;
  const lossUsd = riskUsd + feeUsd;
  const rrRatio = lossUsd > 0 ? rewardUsd / lossUsd : 0;
  const p = Math.max(0.01, Math.min(0.99, (Number(winRatePct) || 50) / 100));
  const q = 1 - p;

  const expectancyR = p * rrRatio - q;
  const kellyFull = rrRatio > 0 ? Math.max(0, p - q / rrRatio) : 0;
  const kellyHalf = kellyFull * 0.5;

  // Monte Carlo (compounded fixed-fractional risk per trade)
  const rng = mulberry32(seed);
  const finals = new Array(trials);
  const maxDds = new Array(trials);
  let ruinCount = 0;
  const sampleCurves = [];
  const fracRisk = rPct / 100;
  const winMult = rrRatio;

  for (let i = 0; i < trials; i++) {
    let cur = eq;
    let peak = eq;
    let worstDd = 0;
    const record = i < 20;
    const curve = record ? [cur] : null;
    for (let t = 0; t < trades; t++) {
      if (cur <= eq * 0.05) { cur = eq * 0.05; worstDd = 0.95; if (record) curve.push(cur); continue; }
      const win = rng() < p;
      cur = win ? cur * (1 + fracRisk * winMult) : cur * Math.max(0.01, 1 - fracRisk);
      if (cur > peak) peak = cur;
      const dd = (peak - cur) / peak;
      if (dd > worstDd) worstDd = dd;
      if (record) curve.push(cur);
    }
    finals[i] = cur;
    maxDds[i] = worstDd;
    if (worstDd >= 0.5) ruinCount++;
    if (record) sampleCurves.push(curve);
  }

  finals.sort((a, b) => a - b);
  maxDds.sort((a, b) => a - b);
  const pick = (arr, pct) => arr[Math.min(arr.length - 1, Math.max(0, Math.floor(pct * (arr.length - 1))))];

  return {
    riskUsd,
    stopPct: stopPct * 100,
    qty,
    notional,
    effLeverage,
    feeUsd,
    rrRatio,
    expectancyR,
    kellyFullPct: kellyFull * 100,
    kellyHalfPct: kellyHalf * 100,
    mcMedian: pick(finals, 0.5),
    mcP5: pick(finals, 0.05),
    mcP95: pick(finals, 0.95),
    mcMedianDdPct: pick(maxDds, 0.5) * 100,
    mcP95DdPct: pick(maxDds, 0.95) * 100,
    probDd50Pct: (ruinCount / trials) * 100,
    sampleCurves,
  };
}
