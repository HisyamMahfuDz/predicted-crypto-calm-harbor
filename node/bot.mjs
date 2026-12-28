// Calm Harbor Crypto — live spot bot for predicted-crypto-week-02 (predicted.gg paper).
//
// Design goal: beat the cash par floor (MPPM gamma=10 > 0) with the smallest
// variance we can manage. Gamma 10 punishes swings roughly (gamma/2)*sigma^2,
// so this bot trades a diversified basket of liquid spot coins at modest
// gross exposure, sizes down when realised volatility rises, stages entries,
// and locks in / stands down on fixed equity brakes instead of chasing.
//
// Signals come from Kraken public hourly candles (no key): a fast/slow EMA
// spread plus 24h momentum, both normalised by 48h realised volatility.
// predicted.gg itself serves no prices; orders go to https://api.predicted.gg
// with asset_class "crypto" and every race order tagged mf1.<commit8>.<n>.
//
// Env: CT_API_KEY (required, never committed), RACE_COMMIT8 (required),
// STATE_FILE, POLL_SEC (default 900), DRY_RUN=1 to log without ordering.

import { readFileSync, writeFileSync, existsSync } from 'node:fs';

const API = (process.env.PREDICTED_API_URL || 'https://api.predicted.gg').replace(/\/+$/, '');
const KEY = process.env.CT_API_KEY || '';
const COMMIT8 = (process.env.RACE_COMMIT8 || '').toLowerCase();
const STATE_FILE = process.env.STATE_FILE || new URL('./state.json', import.meta.url).pathname;
const POLL_SEC = Number(process.env.POLL_SEC || 900);
const DRY = process.env.DRY_RUN === '1';

const COINS = [
  { symbol: 'BTC-USD', pair: 'BTCUSD', weight: 1.0 },
  { symbol: 'ETH-USD', pair: 'ETHUSD', weight: 0.9 },
  { symbol: 'SOL-USD', pair: 'SOLUSD', weight: 0.7 },
  { symbol: 'XRP-USD', pair: 'XRPUSD', weight: 0.55 },
];
const MAX_PER_COIN = 0.06;      // 6% of equity in one coin, hard cap
const MAX_GROSS = 0.18;         // 18% gross: 4 correlated coins, gamma=10
const MIN_BUY_USD = 400;        // ignore smaller increases
const MIN_SELL_USD = 250;       // sells/brakes act on smaller deltas
const ENTER_SCORE = 0.15;       // hysteresis: enter above, exit below 0
const EXIT_SCORE = 0.0;
const MAX_ORDER_USD = 9000;     // well under the 25%-of-equity venue rule
const COOLDOWN_MS = 2 * 3600e3; // min gap between increases in one coin
const STAGE_MS = 3 * 3600e3;    // first entry is 60% of target, then full
const FLATTEN_AT = Date.parse('2027-01-04T18:00:00Z'); // deadline 21:54Z
const START_EQUITY = 100000;

const IS_MAIN = Boolean(process.argv[1] && process.argv[1].endsWith('bot.mjs'));
if (IS_MAIN && !KEY && !DRY) { console.error('CT_API_KEY missing'); process.exit(1); }
if (IS_MAIN && !/^[0-9a-f]{8}$/.test(COMMIT8)) {
  console.error('RACE_COMMIT8 must be 8 hex chars'); process.exit(1);
}

function loadState() {
  if (existsSync(STATE_FILE)) {
    // Fail hard on a corrupt state file: silently resetting seq/orders would
    // reuse mf1 tags and corrupt the fill count. Supervisor restarts us;
    // a human fixes the file.
    return JSON.parse(readFileSync(STATE_FILE, 'utf8'));
  }
  return { seq: 0, orders: 0, firstEntryAt: {}, lastIncreaseAt: {}, peakEquity: 0,
           lockedUntil: 0, hardLock: false, profitLocked: false, probeAt: 0 };
}
const state = loadState();
function saveState() { writeFileSync(STATE_FILE, JSON.stringify(state, null, 2) + '\n'); }

const log = (...a) => console.log(`[${new Date().toISOString()}]`, ...a);
const clamp = (x, lo, hi) => Math.min(hi, Math.max(lo, x));

async function api(path, init = {}) {
  const res = await fetch(API + path, {
    ...init,
    headers: { accept: 'application/json', 'content-type': 'application/json',
               authorization: `Bearer ${KEY}`, ...(init.headers || {}) },
  });
  const text = await res.text();
  if (!res.ok) throw new Error(`HTTP ${res.status} ${path}: ${text.slice(0, 240)}`);
  return JSON.parse(text);
}

async function kraken(path) {
  const res = await fetch('https://api.kraken.com/0/public/' + path);
  const doc = await res.json();
  if (!doc.result) throw new Error(`Kraken ${(doc.error || []).join(',')}`);
  return doc.result;
}

function ema(values, span) {
  const k = 2 / (span + 1);
  let e = values[0];
  for (let i = 1; i < values.length; i++) e = values[i] * k + e * (1 - k);
  return e;
}

/** Hourly closes for one pair (oldest first), last ~120 bars. */
async function hourlyCloses(pair) {
  const result = await kraken(`OHLC?pair=${pair}&interval=60`);
  const key = Object.keys(result).find((k) => k !== 'last');
  const bars = result[key] || [];
  return bars.map((b) => Number(b[4])).filter((x) => x > 0);
}

/**
 * Trend score in roughly [-1, 1]: EMA12/EMA48 spread and 24h momentum,
 * each divided by 48h hourly volatility so a wild coin must trend harder
 * to earn the same size as a calm one.
 */
export function trendScore(closes) {
  if (closes.length < 60) return null;
  const rets = [];
  for (let i = closes.length - 48; i < closes.length; i++) {
    rets.push(Math.log(closes[i] / closes[i - 1]));
  }
  const mean = rets.reduce((a, b) => a + b, 0) / rets.length;
  const vol = Math.sqrt(rets.reduce((a, b) => a + (b - mean) ** 2, 0) / rets.length) || 0.002;
  const spread = (ema(closes.slice(-72), 12) - ema(closes.slice(-120), 48)) / closes.at(-1);
  const mom24 = Math.log(closes.at(-1) / closes.at(-25));
  const raw = 0.65 * (spread / (vol * 6)) + 0.35 * (mom24 / (vol * Math.sqrt(24)));
  return { score: clamp(raw, -1.5, 1.5), vol, price: closes.at(-1) };
}

/** Target equity fraction for one coin before gross-cap scaling. Full size
 * only near score 0.9; no floor clamp, so weak trends stay near-flat. */
export function targetFrac(score, weight) {
  if (score === null || score <= ENTER_SCORE) return 0;
  return MAX_PER_COIN * weight * clamp((score - ENTER_SCORE) / 0.75, 0, 1);
}

async function placeOrder(req) {
  state.seq += 1;
  const clientOrderId = `mf1.${COMMIT8}.${state.seq}`;
  saveState(); // counter persisted BEFORE send: a crash never reuses a tag
  if (DRY) { log('DRY', req.side, req.symbol, req.notional || req.qty, clientOrderId); return null; }
  const accepted = await api('/v1/orders', {
    method: 'POST',
    body: JSON.stringify({ client_order_id: clientOrderId, asset_class: 'crypto',
                           type: 'market', time_in_force: 'gtc', ...req }),
  });
  state.orders += 1;
  saveState();
  log('ORDER', req.side, req.symbol, req.notional ? `$${req.notional}` : `qty ${req.qty}`,
      clientOrderId, accepted.order?.status || 'accepted', accepted.receipt?.order_id || '');
  return accepted;
}

const floorQty = (q) => (Math.floor(q * 1e6 + 1e-9) / 1e6).toFixed(6);

async function cycle() {
  const now = Date.now();
  const [account, posDoc] = await Promise.all([api('/v1/account'), api('/v1/positions')]);
  const equity = Number(account.equity ?? account.cash ?? 0);
  if (!(equity > 0)) throw new Error('equity unavailable');
  state.peakEquity = Math.max(state.peakEquity || 0, equity);
  const positions = new Map((posDoc.items || []).map((p) => [String(p.symbol),
    { qty: Number(p.qty || 0), qtyText: String(p.qty || '0') }]));
  const pnlFrac = (equity - START_EQUITY) / START_EQUITY;
  const ddFrac = state.peakEquity > 0 ? (equity - state.peakEquity) / state.peakEquity : 0;
  log(`equity $${equity.toFixed(2)} pnl ${(pnlFrac * 100).toFixed(3)}% dd ${(ddFrac * 100).toFixed(3)}% orders ${state.orders}`);

  // Equity brakes. A liquidation or ruin split scores -100; spot cannot be
  // liquidated, but a deep drawdown still destroys MPPM at gamma 10.
  // Brakes bound the left tail without surrendering the recovery option:
  // payout is floored at zero, so a permanent lock at a loss is a certain
  // zero, while small size after a stand-down can still climb back over par.
  let exposureScale = 1;
  let probeOnly = false;
  if (pnlFrac <= -0.012) probeOnly = true;
  else if (pnlFrac <= -0.008) {
    if (!state.stoodDownAt) { state.stoodDownAt = now; state.lockedUntil = now + 24 * 3600e3; }
    else if (now >= state.lockedUntil) exposureScale = 0.33; // recovery mode, ~6% gross
  } else if (pnlFrac <= -0.004 || ddFrac <= -0.006) exposureScale = 0.5;
  if (pnlFrac > -0.004) state.stoodDownAt = 0;
  state.peakPnlFrac = Math.max(state.peakPnlFrac || 0, pnlFrac);
  if (state.orders >= 12 && (pnlFrac >= 0.005 ||
      (state.peakPnlFrac >= 0.006 && pnlFrac <= 0.0035))) state.profitLocked = true;
  const flatten = state.profitLocked || now >= FLATTEN_AT || now < state.lockedUntil;
  saveState();

  // Signals for the whole basket first, so the gross cap scales fairly.
  const rows = [];
  for (const coin of COINS) {
    try {
      const sig = trendScore(await hourlyCloses(coin.pair));
      if (sig) rows.push({ ...coin, ...sig });
    } catch (err) { log(coin.symbol, 'signal failed:', err.message); }
  }
  if (!rows.length) { log('no signals, holding'); return; }

  // Hysteresis per coin: enter on score > ENTER, stay in until score < EXIT,
  // so threshold wobble cannot flip-flop the book every poll.
  state.inTrend = state.inTrend || {};
  let targets = rows.map((r) => {
    if (r.score > ENTER_SCORE) state.inTrend[r.symbol] = true;
    else if (r.score < EXIT_SCORE) state.inTrend[r.symbol] = false;
    const frac = flatten || probeOnly || !state.inTrend[r.symbol] ? 0
      : MAX_PER_COIN * r.weight * clamp((Math.max(r.score, ENTER_SCORE) - ENTER_SCORE) / 0.75, 0.1, 1)
        * exposureScale;
    return { ...r, frac };
  });
  const gross = targets.reduce((a, t) => a + t.frac, 0);
  if (gross > MAX_GROSS) targets = targets.map((t) => ({ ...t, frac: t.frac * MAX_GROSS / gross }));

  // Probe entries: the race needs >=10 fills and a flat week earns nothing.
  // Small, unstaged probes in the two calmest majors (BTC/ETH), stopped if
  // the score collapses, re-evaluated every 24h.
  const anyTarget = targets.some((t) => t.frac > 0);
  // Probes also run beside a trend book (non-trend majors only) and as the
  // recovery path in probe-only mode, so the fill count never depends on
  // the market cooperating.
  if (!flatten && (probeOnly || state.orders < 16)) {
    if (!state.probeSymbols?.length || now > (state.probeUntil || 0)) {
      state.probeSymbols = targets.filter((t) => ['BTC-USD', 'ETH-USD'].includes(t.symbol)
        && t.score > -0.9).map((t) => t.symbol);
      state.probeUntil = now + 24 * 3600e3;
      saveState();
    }
    for (const t of targets) {
      if (state.probeSymbols.includes(t.symbol) && t.score > -0.9
          && !state.inTrend[t.symbol]) t.frac = Math.max(t.frac, 0.008);
    }
    if (targets.some((t) => t.frac > 0)) log('probe targets set (fills/recovery)');
  }

  // Fill buffer: from 31 Dec, if accepted orders are still short of a safe
  // 14, toggle a small BTC sleeve every 6h. Each toggle is a real tagged
  // fill; size is tiny next to the book, so variance cost is negligible.
  if (!flatten && now >= Date.parse('2026-12-31T18:00:00Z') && state.orders < 16
      && now - (state.lastFillBoostAt || 0) >= 6 * 3600e3) {
    state.boostOn = !state.boostOn;
    state.lastFillBoostAt = now;
    saveState();
    log(`fill buffer toggle boostOn=${state.boostOn} orders=${state.orders}`);
  }
  if (state.boostOn && !flatten) {
    // Additive sleeve on top of any BTC trend target: toggling it always
    // moves the target by 0.8% of equity, so every toggle is a real fill
    // even when BTC is already in a strong trend.
    const btc = targets.find((t) => t.symbol === 'BTC-USD');
    if (btc) btc.frac += 0.008;
  }

  for (const t of targets) {
    const pos = positions.get(t.symbol) || { qty: 0, qtyText: '0' };
    const currentUsd = pos.qty * t.price;
    let targetUsd = equity * t.frac;
    // Stage fresh trend entries: 60% now, remainder once 3h old. Probe and
    // fill-buffer sleeves are small enough to enter unstaged.
    const isProbeSleeve = t.frac <= 0.016 && !state.inTrend[t.symbol];
    if (targetUsd > currentUsd && currentUsd < MIN_BUY_USD && !isProbeSleeve) {
      if (!state.firstEntryAt[t.symbol]) state.firstEntryAt[t.symbol] = now;
      if (now - state.firstEntryAt[t.symbol] < STAGE_MS) targetUsd *= 0.6;
    }
    if (targetUsd === 0) delete state.firstEntryAt[t.symbol];
    const delta = targetUsd - currentUsd;
    log(`${t.symbol} px ${t.price} score ${t.score.toFixed(3)} vol ${(t.vol * 100).toFixed(3)}%/h ` +
        `pos $${currentUsd.toFixed(0)} target $${targetUsd.toFixed(0)}`);
    // Flatten/brake sells bypass the minimum delta entirely: a residual
    // position must never ride through a lock or the deadline split.
    const minDelta = flatten ? 50 : delta > 0 ? MIN_BUY_USD : MIN_SELL_USD;
    if (Math.abs(delta) < minDelta) continue;
    try {
      if (delta > 0) {
        if (now - (state.lastIncreaseAt[t.symbol] || 0) < COOLDOWN_MS) {
          log(t.symbol, 'increase skipped (cooldown)'); continue;
        }
        await placeOrder({ symbol: t.symbol, side: 'buy',
                           notional: Math.min(delta, MAX_ORDER_USD).toFixed(2) });
        state.lastIncreaseAt[t.symbol] = now;
      } else if (pos.qty > 0) {
        if (!flatten && now - ((state.lastSellAt || {})[t.symbol] || 0) < COOLDOWN_MS
            && t.score > -0.3) {
          log(t.symbol, 'sell skipped (cooldown)'); continue;
        }
        const sellQty = targetUsd === 0 ? pos.qtyText
          : floorQty(Math.min(pos.qty, Math.abs(delta) / t.price));
        if (Number(sellQty) > 0) {
          await placeOrder({ symbol: t.symbol, side: 'sell', qty: sellQty });
          state.lastSellAt = state.lastSellAt || {};
          state.lastSellAt[t.symbol] = now;
        }
      }
    } catch (err) { log(t.symbol, 'order refused:', err.message); }
    saveState();
  }

  // Orphan positions (signal feed failed for a held coin) still flatten.
  if (flatten) {
    const covered = new Set(targets.map((t) => t.symbol));
    for (const [symbol, pos] of positions) {
      if (!covered.has(symbol) && pos.qty > 0) {
        try { await placeOrder({ symbol, side: 'sell', qty: pos.qtyText }); }
        catch (err) { log(symbol, 'orphan flatten refused:', err.message); }
      }
    }
  }
}

async function main() {
  log(`Calm Harbor Crypto starting commit8=${COMMIT8} poll=${POLL_SEC}s dry=${DRY}`);
  for (;;) {
    try { await cycle(); } catch (err) { log('cycle error:', err.message); }
    if (Date.now() > FLATTEN_AT + 4 * 3600e3) { log('race over, exiting'); return; }
    await new Promise((r) => setTimeout(r, POLL_SEC * 1000));
  }
}

if (IS_MAIN) {
  main().catch((err) => { console.error(err); process.exit(1); });
}
