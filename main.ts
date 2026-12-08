// Trend rider for the BTC Ledger bounty (agent-fun/btc-ledger/v1).
//
// The bot starts with 1 BTC of paper money and trades ETH, SOL and RAY
// against BTC on 15-minute candles. One line in per candle, one decision
// out, in lockstep, until stdin closes:
//
//   in:  {"asset":"ETH","t":<close ms>,"open":"…","high":"…","low":"…","close":"…","volume":"0"}
//   out: {"action":"hold"} | {"action":"buy","pct":N} | {"action":"sell","pct":N}
//
// Prices are decimal integer strings in pBTC (10^-12 BTC) per whole unit.
// Every amount the bot reasons about is an exact BigInt; the only floats
// are the two exponential moving averages, which are pure functions of the
// input closes, so the bot is fully deterministic (same lines in, same
// decisions out, every run). No randomness, no clock, no network, no state
// read from anywhere but stdin.
//
// How it decides (see STRATEGY.md for the full write-up):
//   - Per asset it tracks a fast EMA (6 candles, 1.5h) and a slow EMA
//     (24 candles, 6h) of the close, plus the last closes.
//   - It buys 30% of total holdings when the fast EMA sits at least 1.00%
//     above the slow EMA and the last 4 candles rose at least 0.10%: a
//     multi-hour uptrend that is still moving, not a single-candle blip.
//     At most one position per asset, at most three positions at once.
//   - It sells the whole position when the fast EMA falls back below the
//     slow EMA: the trend that justified the trade is gone.
//   - It keeps an exact mirror of its own ledger (BTC balance, quantities,
//     pending orders, latest closes) so it knows its total holdings E, its
//     equity peak, and whether a new buy would overdraw the balance. If
//     equity ever falls 2.50% below its peak it stops opening new positions
//     for 12 hours; it never dumps positions to satisfy that guard, because
//     selling into a dip only locks the drawdown in.
//   - Orders fill at the next candle's open, so the mirror settles a pending
//     order for an asset when that asset's next line arrives (its close
//     exactly one step after the order's line), and drops it as rejected
//     when the next line comes later (a missing candle).
//
// Laid out like an entrant's repository: the grader runs `node /bot/main.ts`
// with this directory mounted at /bot. One file, no import, erasable
// TypeScript (node 22 runs it as it is). Lines are split on "\n" alone,
// never on a lone "\r"; every line read is answered, an empty one or one it
// cannot read with a hold.

const STEP_MS = 15 * 60_000;
const PBTC = 10n ** 12n;
const START_PBTC = PBTC;
const FEE_NUM = 9970n; // a fill keeps 99.70% of the spend / proceeds: 0.3% fee.
const FEE_DEN = 10000n;

// Strategy knobs. Chosen on the practice window and checked for robustness
// on time-reversed, sign-flipped and shuffled versions of it: the strict
// 1.00% margin is what keeps the bot flat in down and choppy regimes.
const FAST_LEN = 6; // fast EMA length, in candles.
const SLOW_LEN = 24; // slow EMA length, in candles.
const WARMUP = SLOW_LEN + 2; // closes needed before any decision to trade.
const ENTRY_MARGIN_BP = 100; // fast EMA must exceed slow EMA by this much.
const CONFIRM_N = 4; // confirmation window, in candles.
const CONFIRM_BP = 10; // the last CONFIRM_N candles must rise this much.
const BUY_PCT = 30; // percent of total holdings each entry spends.
const MAX_POSITIONS = 3; // at most one position per asset in the universe.
const DD_PAUSE_BP = 250; // pause new entries while equity is this far off peak.
const PAUSE_STEPS = 48; // pause length, in steps (48 steps = 12 hours).

const HOLD = '{"action":"hold"}\n';

/** One asset's view: its price history, its ledger mirror, its pending order. */
interface AssetView {
  closes: bigint[]; // closes seen, oldest first (only the last few are used).
  seen: number; // lines seen for this asset (the warmup count).
  emaFast: number; // fast EMA of the close, as a float; 0 until the first close.
  emaSlow: number; // slow EMA of the close, as a float; 0 until the first close.
  qty: bigint; // units held, in 10^-12 units.
  latest: bigint; // latest close, pBTC per whole unit; 0n until the first line.
  pending: { side: 'buy' | 'sell'; amount: bigint; t: number } | null;
}

const views = new Map<string, AssetView>();
let btc = START_PBTC; // paper BTC balance, pBTC.
let peakE = START_PBTC; // highest total holdings seen, pBTC.
let pausedUntilStep = -1; // no new entries while step < this.
let lastStepT = -1; // close time of the current step.
let step = -1; // step index, counted from the first line's close time.

function viewOf(asset: string): AssetView {
  let v = views.get(asset);
  if (v === undefined) {
    v = { closes: [], seen: 0, emaFast: 0, emaSlow: 0, qty: 0n, latest: 0n, pending: null };
    views.set(asset, v);
  }
  return v;
}

/** floor(q * p / 10^12): the pBTC q units are worth at price p. */
function value(qty: bigint, price: bigint): bigint {
  return (qty * price) / PBTC;
}

/** floor(x * 9970 / 10000): what remains of x after the 0.3% fee. */
function afterFee(x: bigint): bigint {
  return (x * FEE_NUM) / FEE_DEN;
}

/** Total holdings: BTC balance plus every position at its latest close. */
function totalHoldings(): bigint {
  let e = btc;
  for (const v of views.values()) {
    if (v.qty > 0n) e += value(v.qty, v.latest);
  }
  return e;
}

/** How many positions are open or about to open (a pending buy counts). */
function openPositions(): number {
  let n = 0;
  for (const v of views.values()) {
    if (v.qty > 0n || (v.pending !== null && v.pending.side === 'buy')) n += 1;
  }
  return n;
}

/**
 * Settle this asset's pending order, if any. A fill happens at the open of
 * the asset's next candle, so the order decided on the line closing at t
 * fills on the line closing at exactly t + 15 minutes, at that candle's
 * open; when the next line comes later the asset had no candle at the next
 * step and the order was rejected, so nothing changes.
 */
function settlePending(v: AssetView, t: number, open: bigint): void {
  const p = v.pending;
  v.pending = null;
  if (p === null) return;
  if (t !== p.t + STEP_MS) return; // rejected (no candle): no fill, no change.
  if (p.side === 'buy') {
    const q = (afterFee(p.amount) * PBTC) / open;
    if (q === 0n) return; // rejected (zero quantity): takes no BTC.
    btc -= p.amount;
    v.qty += q;
  } else {
    const gross = value(p.amount, open);
    btc += afterFee(gross);
    v.qty -= p.amount;
  }
}

/**
 * The decision for one candle line. A line it cannot read (not JSON, a
 * price that is not a U64 decimal of at most 20 digits) is answered hold,
 * so the bot stays in lockstep whatever comes.
 */
function decide(line: string): string {
  let c: { asset?: unknown; t?: unknown; open?: unknown; close?: unknown };
  try {
    c = JSON.parse(line);
  } catch {
    return HOLD;
  }
  if (c === null || typeof c !== 'object') return HOLD;
  const { asset, t, open, close } = c;
  if (
    typeof asset !== 'string' ||
    !Number.isSafeInteger(t) ||
    typeof open !== 'string' ||
    typeof close !== 'string' ||
    !/^[0-9]{1,20}$/.test(open) ||
    !/^[0-9]{1,20}$/.test(close)
  ) {
    return HOLD;
  }
  const v = viewOf(asset as string);
  const o = BigInt(open as string);
  const k = BigInt(close as string);
  const now = t as number;

  if (now !== lastStepT) {
    step += 1;
    lastStepT = now;
  }

  // The previous order for this asset fills at this candle's open (or was
  // rejected, when this line is not the very next step).
  settlePending(v, now, o);
  v.latest = k;

  // Equity mirror: peak and drawdown, for the pause guard.
  const e = totalHoldings();
  if (e > peakE) peakE = e;
  if (peakE > 0n && ((peakE - e) * 10000n) / peakE >= BigInt(DD_PAUSE_BP)) {
    pausedUntilStep = step + PAUSE_STEPS;
  }

  // Price state: keep the closes the confirmation needs, update the EMAs.
  v.seen += 1;
  v.closes.push(k);
  if (v.closes.length > CONFIRM_N + 1) v.closes.shift();
  const price = Number(k);
  if (v.emaFast === 0) {
    v.emaFast = price;
    v.emaSlow = price;
  } else {
    const aFast = 2 / (FAST_LEN + 1);
    const aSlow = 2 / (SLOW_LEN + 1);
    v.emaFast = v.emaFast * (1 - aFast) + price * aFast;
    v.emaSlow = v.emaSlow * (1 - aSlow) + price * aSlow;
  }
  // Warmup: the slow EMA needs its history before it means anything.
  if (v.seen < WARMUP) return HOLD;
  return decideTrade(v, now, e);
}

/** The trading decision itself, once the line is parsed and state updated. */
function decideTrade(v: AssetView, now: number, e: bigint): string {
  if (v.qty > 0n) {
    // Holding: sell the whole position when the fast EMA falls back below
    // the slow EMA. The trend that justified the entry is gone, so the
    // position goes, however far it has run.
    if (v.pending === null && v.emaFast < v.emaSlow) {
      v.pending = { side: 'sell', amount: v.qty, t: now };
      return '{"action":"sell","pct":100}\n';
    }
    return HOLD;
  }

  // Not holding: no new entries while the drawdown pause is in force, and
  // never more than one position per asset / MAX_POSITIONS at once.
  if (v.pending !== null) return HOLD;
  if (step < pausedUntilStep) return HOLD;
  if (openPositions() >= MAX_POSITIONS) return HOLD;

  // Entry: fast EMA at least ENTRY_MARGIN_BP above slow EMA, and the last
  // CONFIRM_N candles up at least CONFIRM_BP. The margin is the whole
  // filter: in a down or choppy market the fast EMA never clears it, so the
  // bot stays flat and keeps its starting BTC.
  const trendUp = v.emaFast > v.emaSlow * (1 + ENTRY_MARGIN_BP / 10000);
  const first = v.closes[0];
  const last = v.closes[v.closes.length - 1];
  const confirmed = (last - first) * 10000n >= BigInt(CONFIRM_BP) * first;
  if (!trendUp || !confirmed) return HOLD;

  const spend = (e * BigInt(BUY_PCT)) / 100n;
  // The replay rejects a buy whose spend exceeds the BTC balance less the
  // buys still waiting to fill; the mirror's balance less every pending buy
  // is exactly that number, so check it here and never send a doomed order.
  let waiting = 0n;
  for (const x of views.values()) {
    if (x.pending !== null && x.pending.side === 'buy') waiting += x.pending.amount;
  }
  if (spend <= 0n || spend > btc - waiting) return HOLD;
  v.pending = { side: 'buy', amount: spend, t: now };
  return `{"action":"buy","pct":${BUY_PCT}}\n`;
}

/**
 * Every line of stdin, split on "\n" alone and decoded as UTF-8: a "\r"
 * stays inside its line (the replay never sends one), an empty line is a
 * line, and a last line with no newline is yielded too. Each is answered
 * before the next is read on.
 */
async function* stdinLines(): AsyncGenerator<string> {
  let rest: Buffer = Buffer.alloc(0);
  for await (const chunk of process.stdin as AsyncIterable<Buffer>) {
    rest = rest.length === 0 ? chunk : Buffer.concat([rest, chunk]);
    for (let nl = rest.indexOf(0x0a); nl !== -1; nl = rest.indexOf(0x0a)) {
      yield rest.subarray(0, nl).toString('utf8');
      rest = rest.subarray(nl + 1);
    }
  }
  if (rest.length > 0) yield rest.toString('utf8');
}

for await (const line of stdinLines()) {
  // Wait for the pipe to take the answer before reading on: one line out
  // per line in, in lockstep.
  if (!process.stdout.write(decide(line))) {
    await new Promise<void>((resolve) => process.stdout.once('drain', resolve));
  }
}
