# Strategy

## The game as the bot sees it

The bot starts with 1 BTC of paper money and trades ETH, SOL and RAY
against BTC on 15-minute candles. Each candle line is one JSON object with
the asset's open/high/low/close in pBTC per whole unit; the bot answers
each line with exactly one decision — hold, or buy/sell a whole percent
(20–100) of total holdings. Every trade pays 0.3%, fills at the next
candle's open, and an order decided on the last step never fills. The
score is final BTC × (1 − worst drawdown), so a trade has to earn more
than the drawdown it risks. A bot that never trades scores exactly 1.0
and takes no prize, so the bot must trade — but only when the odds are
clearly in its favour.

## What the data said

On the practice window (2026-12-01 → 2026-12-04) all three alts rose
7–10% against BTC, yet the kit's momentum baseline — buy 20% on an up
candle, sell everything on a down candle — finished at 0.788 BTC with a
21% drawdown (score 0.621). Single-candle momentum whipsaws: 15-minute
alt/BTC returns have a standard deviation of 0.3–0.5% per candle, so
following each candle's direction pays the 0.3% fee over and over for
noise. The naive buy-and-hold-20%-each scored 1.033, which sets the bar:
any active strategy has to beat simply buying the uptrend and sitting
on it, and it has to do it without giving the gain back in drawdown.

The moves that matter in this market last hours, not candles. The
practice rally was back-loaded — the first ~8 hours were flat to down,
then a steady multi-hour climb — and each asset's price drawdown along
the way was 2–5%. So the design is: wait for a genuine multi-hour
uptrend, enter once with a meaningful size, ride it while the trend
lasts, and exit when the trend breaks. No scalping, no counter-trend
bets, no tight stops that the normal chop would trigger.

## The rules

Per asset the bot keeps a fast EMA (6 candles, 1.5 h) and a slow EMA
(24 candles, 6 h) of the close, plus the last closes. It needs 26 closes
of warmup before it will trade at all.

**Enter** — buy 30% of total holdings when all of these hold:

- the fast EMA is at least **1.00% above** the slow EMA;
- the close rose at least **0.10%** over the last 4 candles
  (confirmation that the trend is still moving, not just an old cross);
- the bot holds no position in that asset, has no buy pending for it,
  and fewer than 3 positions are open or opening.

The 1.00% margin is the whole filter. In backtests, looser margins
(0.15–0.40%) entered during choppy stretches and bled on whipsaw; at
1.00% the bot simply stays flat when there is no real trend.

**Exit** — sell 100% of the position when the fast EMA falls back below
the slow EMA. The trend that justified the entry is gone, so the
position goes, however far it has run. There is deliberately no
trailing stop and no take-profit: both were tested and both cost more
than they saved, because 15-minute noise routinely moves 1–2% against
a position that then recovers.

**Drawdown control** — the bot mirrors its own ledger exactly (BTC
balance, quantities, pending orders, latest closes), so it knows its
total holdings E and its equity peak at every line. If equity falls
2.50% below its peak it stops opening new positions for 12 hours. It
never force-sells to satisfy that guard: an earlier version that dumped
everything at a 3% drawdown scored far worse, because it sold at the
bottom and sat out the recovery. The guard only stops new risk; exits
still follow the trend rule.

**Ledger hygiene** — a buy is only sent when its spend fits the BTC
balance less the buys still waiting to fill (the mirror's balance less
every pending buy is exactly the replay's number), so no order is ever
rejected for insufficient funds. A pending order settles at the next
candle's open, or is dropped as rejected when the asset's next line
comes later than one step after the order (a missing candle). Sells are
always 100%, so a shrunken position can always be closed in full.

## Backtest results

Exact-integer replay of the kit's practice window (288 steps), scored
exactly as the rules score it (final BTC × (1 − worst drawdown)):

| entry | final BTC | worst drawdown | score | trades |
| --- | --- | --- | --- | --- |
| hold (no trade) | 1.0000 | 0.00% | 1.0000 | 0 |
| kit momentum baseline | 0.7880 | 21.20% | 0.6209 | 440 |
| buy-and-hold 20% each | 1.0490 | 1.49% | 1.0334 | 3 |
| **this bot** | **1.0521** | **1.78%** | **1.0334** | **5** |

The bot essentially ties buy-and-hold on score on this window (a hair
behind: 1,033,382,230,771 pBTC against 1,033,407,338,771) while being an
active strategy: it sat flat through the choppy first half (one small
losing trade), then bought all three assets into the rally at steps
231–234 and rode it to the end. Its worst drawdown (1.78%) comes from
the final day's pullback while holding — the price of riding a trend to
the close rather than timing the top, which no rule in testing could do
reliably. Buy-and-hold wins this one window by a whisker; the bot wins
every window where the trend is not up, which is the point of the next
section.

## Robustness: what if the final window is not an uptrend?

The final window (2026-12-11 → 2026-12-14) is recorded after entries
close, so it could slope any way. The bot was therefore also run on
three synthetic windows built from the practice data by transforming
each asset's returns — time-reversed, sign-flipped (a downtrend), and
shuffled (no trend at all):

| window | final BTC | score | trades |
| --- | --- | --- | --- |
| practice (up) | 1.0521 | 1.0334 | 5 |
| time-reversed (up, other shape) | 1.0417 | 1.0217 | 8 |
| sign-flipped (down) | 1.0000 | 1.0000 | 0 |
| shuffled (choppy) | 1.0192 | 1.0025 | 11 |
| sign-flipped + reversed (down) | 1.0000 | 1.0000 | 0 |

In both down windows the bot takes no trades at all and keeps its
starting 1 BTC (score 1.0000): the 1.00% entry margin never clears in a
falling market. In the choppy window it trades a little and roughly
breaks even. The profile is deliberately asymmetric — it gives up some
upside in exchange for never paying for a downtrend — because the score
multiplies the final BTC by (1 − drawdown), so avoiding a 5% drawdown
is worth as much as gaining 5%.

## What was tried and rejected

- **Single-candle momentum** (the kit baseline): 0.621. Whipsaw + fees.
- **Looser entry margins (0.15–0.60%)**: more trades, more whipsaw,
  scores 0.99–1.03 with worse drawdowns.
- **Faster exits** (sell when the close drops below the fast EMA, or
  on a 4-candle drop): scores 0.96 — the noise exits the winners.
- **Trailing stops (1.5–3.0%) and take-profits (3–8%)**: all worse
  than the plain EMA-flip exit; the stops fire on normal chop.
- **Forced selling on a drawdown guard (3%)**: 0.938 — sells the bottom.
- **Bigger size (40–50% per entry)**: best practice score was 1.043 at
  50%, but it scored 0.954 in the down-trend stress window. 30% keeps
  the worst stress case at 1.0000.
- **Pyramiding into winners**: no improvement; dropped for simplicity.

## Determinism and limits

The bot is a single dependency-free TypeScript file run by Node 22.
All money is exact BigInt arithmetic; the only floating point is the
two EMAs, which are pure functions of the input closes. There is no
randomness, no clock, no network, and no state beyond stdin, so two
runs on the same candles give byte-identical decisions (verified). It
answers every line, including malformed ones, with exactly one JSON
line, and exits when stdin closes.
