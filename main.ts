// Hourly Solana-universe momentum bot.
//
// Idea: every 4 bars, once at least 18 bars of history exist, rank the
// universe by volatility-adjusted momentum and hold the strongest names.
// Momentum blends the 18h and 36h returns (0.6 / 0.4) and divides by the
// 24h realised volatility, so a steady climb outranks a jumpy spike of
// the same size. The top two positive names are held, weighted by inverse
// volatility; total exposure scales with market breadth (the share of
// names with positive momentum) around a 0.22 base weight per name. When
// nothing has positive momentum the bot keeps only a 0.07 probe in the
// least-bad name and sits in cash. A 2%-of-equity no-trade band keeps
// turnover (and fees) down, sells are sent before buys (sell quantities
// converted through each symbol's qty/price scales, buys sized by quote
// notional), and every order caps slippage at 60 bps.
import { runBars, type BarsState, type Batch, type OrderInput } from "./vendor/makefun-bars.ts";

const REBALANCE_EVERY = 4; // bars between rebalances
const MIN_HISTORY = 18; // bars required before the first decision
const BASE_WEIGHT = 0.22; // per-name base weight before breadth scaling
const PROBE_WEIGHT = 0.07; // exposure when no momentum is positive
const BAND = 0.02; // no-trade band, as a fraction of equity
const MAX_SLIPPAGE_BPS = 60;
const VOL_FLOOR = 0.0005; // guards the score against a flat tape

interface Signal {
  symbol: string;
  score: number;
  vol: number;
}

class MomentumBot {
  // Close prices per symbol, oldest first, in quote units per asset unit.
  private closes = new Map<string, number[]>();
  private batchesSeen = 0;

  onBatch(state: BarsState, batch: Batch): OrderInput[] {
    this.record(state, batch);
    this.batchesSeen += 1;
    if (state.warmingUp) return [];
    if (this.batchesSeen < MIN_HISTORY) return [];
    if ((this.batchesSeen - MIN_HISTORY) % REBALANCE_EVERY !== 0) return [];

    const signals = this.rank(state);
    if (signals.length === 0) return [];
    const targets = this.targetWeights(signals);
    return this.ordersFor(state, targets);
  }

  private record(state: BarsState, batch: Batch): void {
    for (const bar of batch.bars) {
      const meta = state.symbols.get(bar.symbol);
      if (!meta) continue;
      const price = Number(BigInt(bar.c)) / 10 ** meta.price_scale;
      if (!(price > 0)) continue;
      const series = this.closes.get(bar.symbol) ?? [];
      series.push(price);
      if (series.length > 200) series.splice(0, series.length - 200);
      this.closes.set(bar.symbol, series);
    }
  }

  private rank(state: BarsState): Signal[] {
    const signals: Signal[] = [];
    for (const symbol of state.symbols.keys()) {
      const series = this.closes.get(symbol);
      if (!series || series.length < MIN_HISTORY + 1) continue;
      const now = series[series.length - 1];
      const ret18 = now / series[series.length - 1 - 18] - 1;
      const look36 = Math.min(36, series.length - 1);
      const ret36 = now / series[series.length - 1 - look36] - 1;
      const vol = Math.max(this.realisedVol(series, 24), VOL_FLOOR);
      const score = (0.6 * ret18 + 0.4 * ret36) / vol;
      signals.push({ symbol, score, vol });
    }
    signals.sort((a, b) => b.score - a.score);
    return signals;
  }

  // Standard deviation of the last `window` hourly log returns.
  private realisedVol(series: number[], window: number): number {
    const returns: number[] = [];
    for (let i = Math.max(1, series.length - window); i < series.length; i++) {
      returns.push(Math.log(series[i] / series[i - 1]));
    }
    if (returns.length < 2) return VOL_FLOOR;
    const mean = returns.reduce((sum, r) => sum + r, 0) / returns.length;
    const variance =
      returns.reduce((sum, r) => sum + (r - mean) ** 2, 0) / (returns.length - 1);
    return Math.sqrt(variance);
  }

  private targetWeights(signals: Signal[]): Map<string, number> {
    const targets = new Map<string, number>();
    const positive = signals.filter((s) => s.score > 0);
    if (positive.length === 0) {
      // Nothing is working: keep a small probe in the least-bad name.
      targets.set(signals[0].symbol, PROBE_WEIGHT);
      return targets;
    }
    const breadth = positive.length / signals.length;
    const picked = positive.slice(0, 2);
    const gross = BASE_WEIGHT * picked.length * (0.35 + 0.65 * breadth);
    const inverseVol = picked.map((s) => 1 / s.vol);
    const inverseTotal = inverseVol.reduce((sum, v) => sum + v, 0);
    picked.forEach((signal, i) => {
      targets.set(signal.symbol, (gross * inverseVol[i]) / inverseTotal);
    });
    return targets;
  }

  private ordersFor(state: BarsState, targets: Map<string, number>): OrderInput[] {
    const equity = Number(state.equity);
    if (!(equity > 0)) return [];
    const minNotional = Number(BigInt(state.hello.fees.min_notional_quote_units));
    const sells: OrderInput[] = [];
    const buys: OrderInput[] = [];
    let expectedSellProceeds = 0;

    const symbols = new Set<string>([...state.symbols.keys(), ...targets.keys()]);
    for (const symbol of symbols) {
      const heldQty = state.positions.get(symbol)?.qty ?? 0n;
      const heldValue = heldQty > 0n ? Number(state.value(symbol, heldQty)) : 0;
      const targetValue = (targets.get(symbol) ?? 0) * equity;
      const diff = targetValue - heldValue;
      if (Math.abs(diff) <= BAND * equity) continue; // inside the no-trade band
      if (diff < 0 && heldQty > 0n) {
        const qty = this.sellQty(state, symbol, heldQty, -diff, targetValue);
        if (qty > 0n) {
          sells.push({ side: "sell", symbol, qty, max_slippage_bps: MAX_SLIPPAGE_BPS });
          expectedSellProceeds += Math.min(-diff, heldValue);
        }
      } else if (diff > 0 && diff >= minNotional) {
        buys.push({
          side: "buy",
          symbol,
          notional_quote_units: BigInt(Math.floor(diff)),
          max_slippage_bps: MAX_SLIPPAGE_BPS,
        });
      }
    }

    // Buys are funded by cash on hand plus the sells sent ahead of them;
    // trim from the smallest buy if that budget is exceeded.
    let budget = Number(state.cash) + expectedSellProceeds;
    const fundedBuys: OrderInput[] = [];
    for (const buy of buys) {
      if (buy.side !== "buy") continue;
      const notional = Number(buy.notional_quote_units);
      if (notional <= budget) {
        fundedBuys.push(buy);
        budget -= notional;
      } else if (budget >= minNotional) {
        fundedBuys.push({ ...buy, notional_quote_units: BigInt(Math.floor(budget)) });
        budget = 0;
      }
    }

    const maxOrders = state.hello.caps.max_orders_per_bar;
    return [...sells, ...fundedBuys].slice(0, maxOrders);
  }

  // Convert a quote-unit sell amount into asset qty at the symbol's scales:
  // value = qty * price * 10^quote_scale / 10^(qty_scale + price_scale),
  // solved for qty. A full exit sells the entire held quantity.
  private sellQty(
    state: BarsState,
    symbol: string,
    heldQty: bigint,
    sellValue: number,
    targetValue: number,
  ): bigint {
    if (targetValue <= 0) return heldQty;
    const meta = state.symbols.get(symbol);
    const price = state.close(symbol);
    if (!meta || price === null || price <= 0n) return 0n;
    const numerator =
      BigInt(Math.floor(sellValue)) * 10n ** BigInt(meta.qty_scale + meta.price_scale);
    const denominator = price * 10n ** BigInt(state.hello.capital.quote_scale);
    const qty = numerator / denominator;
    return qty > heldQty ? heldQty : qty;
  }
}

await runBars(new MomentumBot());
