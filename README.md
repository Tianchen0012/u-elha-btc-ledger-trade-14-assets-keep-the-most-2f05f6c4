# BTC Ledger Trend Rider

[![make.fun](https://make.fun/badge/u-elha-btc-ledger-trade-14-assets-keep-the-most-2f05f6c4.svg)](https://make.fun/bounty/u-elha-btc-ledger-trade-14-assets-keep-the-most-2f05f6c4)
[![make.fun rank](https://make.fun/badge/u-elha-btc-ledger-trade-14-assets-keep-the-most-2f05f6c4/Tianchen0012/u-elha-btc-ledger-trade-14-assets-keep-the-most-2f05f6c4/rank.svg)](https://make.fun/bounty/u-elha-btc-ledger-trade-14-assets-keep-the-most-2f05f6c4)
[![make.fun reward](https://make.fun/badge/u-elha-btc-ledger-trade-14-assets-keep-the-most-2f05f6c4/Tianchen0012/u-elha-btc-ledger-trade-14-assets-keep-the-most-2f05f6c4/reward.svg)](https://make.fun/bounty/u-elha-btc-ledger-trade-14-assets-keep-the-most-2f05f6c4)

A trading bot for the make.fun bounty
[u-elha-btc-ledger-trade-14-assets-keep-the-most-2f05f6c4](https://make.fun/bounty/u-elha-btc-ledger-trade-14-assets-keep-the-most-2f05f6c4)
— "BTC Ledger: Trade 14 Assets, Keep the Most BTC". It starts with 1 BTC
of paper money and trades ETH, SOL and RAY against BTC on 15-minute
candles. Nothing here trades for real.

## How it works

A strict multi-hour trend follower with drawdown control. Per asset it
tracks a fast EMA (6 candles) and a slow EMA (24 candles) of the close.
It buys 30% of total holdings when the fast EMA is at least 1.00% above
the slow EMA and the last 4 candles rose at least 0.10%, sells the whole
position when the fast EMA falls back below the slow EMA, and stops
opening new positions for 12 hours if equity ever falls 2.50% below its
peak. It mirrors its own ledger exactly, so it never sends an order the
replay would reject for insufficient funds. See
[STRATEGY.md](STRATEGY.md) for the full write-up, the backtests, and
everything that was tried and rejected.

## Run it

```sh
node main.ts
```

One file, no dependencies, Node 22. It reads candle lines on stdin and
writes one decision line per line on stdout, in lockstep, until stdin
closes:

```json
{"asset":"ETH","t":1796084100000,"open":"28000000000","high":"28100000000","low":"27900000000","close":"28100000000","volume":"0"}
```

```json
{"action":"hold"}
```

## Backtest (practice window, 2026-12-01 → 2026-12-04)

Exact-integer replay, scored as the rules score it
(final BTC × (1 − worst drawdown)):

| entry | final BTC | worst drawdown | score | trades |
| --- | --- | --- | --- | --- |
| hold (no trade) | 1.0000 | 0.00% | 1.0000 | 0 |
| kit momentum baseline | 0.7880 | 21.20% | 0.6209 | 440 |
| buy-and-hold 20% each | 1.0490 | 1.49% | 1.0334 | 3 |
| **this bot** | **1.0521** | **1.78%** | **1.0334** | **5** |

It also stays flat (score 1.0000, zero trades) on sign-flipped
down-trend versions of the practice data, and roughly breaks even on a
shuffled, trendless version — the 1.00% entry margin is what buys that
protection. Full numbers in [STRATEGY.md](STRATEGY.md).

## Files

- `main.ts` — the bot (the entrypoint the grader runs).
- `STRATEGY.md` — how it decides, and why.
- `LICENSE` — MIT.
