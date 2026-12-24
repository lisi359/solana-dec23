# Hourly Solana momentum bot

[![make.fun](https://make.fun/badge/u-anhtan7d123-hourly-solana-trading-3554cf3e.svg?utm_source=github&utm_medium=readme&utm_campaign=u-anhtan7d123-hourly-solana-trading-3554cf3e)](https://make.fun/bounty/u-anhtan7d123-hourly-solana-trading-3554cf3e?utm_source=github&utm_medium=readme&utm_campaign=u-anhtan7d123-hourly-solana-trading-3554cf3e)
[![rank](https://make.fun/badge/u-anhtan7d123-hourly-solana-trading-3554cf3e/lisi359/solana-dec23/rank.svg?utm_source=github&utm_medium=readme&utm_campaign=u-anhtan7d123-hourly-solana-trading-3554cf3e)](https://make.fun/bounty/u-anhtan7d123-hourly-solana-trading-3554cf3e/leaderboard?utm_source=github&utm_medium=readme&utm_campaign=u-anhtan7d123-hourly-solana-trading-3554cf3e)
[![reward](https://make.fun/badge/u-anhtan7d123-hourly-solana-trading-3554cf3e/lisi359/solana-dec23/reward.svg?utm_source=github&utm_medium=readme&utm_campaign=u-anhtan7d123-hourly-solana-trading-3554cf3e)](https://make.fun/bounty/u-anhtan7d123-hourly-solana-trading-3554cf3e/leaderboard?utm_source=github&utm_medium=readme&utm_campaign=u-anhtan7d123-hourly-solana-trading-3554cf3e)

A volatility-adjusted momentum strategy for the hourly Solana universe.
Every 4 bars, after 18 bars of history, each symbol is scored by
`(0.6 * 18h return + 0.4 * 36h return) / 24h realised volatility`. The bot
holds the two strongest positive names, inverse-volatility weighted, with
total exposure scaled by market breadth (`0.35 + 0.65 * breadth`) around a
0.22 base weight per name. With no positive momentum it keeps only a 0.07
probe in the least-bad name and otherwise holds cash. A 2%-of-equity
no-trade band limits turnover, sells go out before buys, sell quantities
are converted through each symbol's qty/price/quote scales, buys are sized
by quote notional, and slippage is capped at 60 bps per order.

## Run

The bot speaks the make.fun bars protocol over stdin/stdout via the
vendored `vendor/makefun-bars.ts` shim:

```sh
node main.ts
```

In practice it is driven by the competition harness (locally:
`makefun.mjs grade-local --driver process`), which feeds hourly bars and
collects the orders returned for each batch.
