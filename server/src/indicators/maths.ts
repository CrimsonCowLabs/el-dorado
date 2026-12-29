// The maths of the core's own Indicators (#162), moved here from the web app's lib/indicators.ts
// unchanged, so the server calculates exactly what the chart drew before Indicators were
// registered: the chart now asks the server for every value it draws. Each takes bars oldest
// first and answers points at the bars' times, from the first bar it has a value for.
//
// BOLL, RSI and MACD clamp their periods to the bars there are, so a thin window still draws a
// best-effort line, as they always have.

type Bar = { time: number; high: number; low: number; close: number; volume: number };

export type Point = { time: number; value: number };

export function sma(candles: readonly Bar[], period: number): Point[] {
  const out: Point[] = [];
  let sum = 0;
  for (let i = 0; i < candles.length; i++) {
    sum += candles[i].close;
    if (i >= period) sum -= candles[i - period].close;
    if (i >= period - 1) out.push({ time: candles[i].time, value: sum / period });
  }
  return out;
}

export function ema(candles: readonly Bar[], period: number): Point[] {
  const out: Point[] = [];
  const k = 2 / (period + 1);
  let prev: number | null = null;
  for (const c of candles) {
    prev = prev === null ? c.close : c.close * k + prev * (1 - k);
    out.push({ time: c.time, value: prev });
  }
  return out.slice(period - 1);
}

export function vwap(candles: readonly Bar[]): Point[] {
  const out: Point[] = [];
  let cumPV = 0;
  let cumV = 0;
  for (const c of candles) {
    const typical = (c.high + c.low + c.close) / 3;
    cumPV += typical * c.volume;
    cumV += c.volume;
    if (cumV > 0) out.push({ time: c.time, value: cumPV / cumV });
  }
  return out;
}

export function rsi(candles: readonly Bar[], period = 14): Point[] {
  // Clamp to however many diffs are actually available so a thin window
  // (fewer than `period` + 1 candles — e.g. early in a 1D session) still
  // plots a best-effort line instead of going blank until it fills up.
  const effPeriod = Math.max(1, Math.min(period, candles.length - 1));
  const out: Point[] = [];
  let avgGain = 0;
  let avgLoss = 0;
  for (let i = 1; i < candles.length; i++) {
    const diff = candles[i].close - candles[i - 1].close;
    const gain = Math.max(diff, 0);
    const loss = Math.max(-diff, 0);
    if (i <= effPeriod) {
      avgGain += gain / effPeriod;
      avgLoss += loss / effPeriod;
      if (i === effPeriod) {
        const rs = avgLoss === 0 ? 100 : avgGain / avgLoss;
        out.push({ time: candles[i].time, value: 100 - 100 / (1 + rs) });
      }
    } else {
      avgGain = (avgGain * (effPeriod - 1) + gain) / effPeriod;
      avgLoss = (avgLoss * (effPeriod - 1) + loss) / effPeriod;
      const rs = avgLoss === 0 ? 100 : avgGain / avgLoss;
      out.push({ time: candles[i].time, value: 100 - 100 / (1 + rs) });
    }
  }
  return out;
}

export function macd(candles: readonly Bar[], fast = 12, slow = 26, signal = 9): {
  macd: Point[];
  signal: Point[];
  histogram: Point[];
} {
  // Clamp fast/slow/signal to the available candle count so a thin window
  // (fewer than `slow` candles — e.g. the first day of a 5D view) still
  // plots a best-effort line instead of going blank until it fills up.
  const effSlow = Math.max(1, Math.min(slow, candles.length));
  const effFast = Math.max(1, Math.min(fast, Math.max(1, effSlow - 1)));
  const emaAll = (period: number): number[] => {
    const k = 2 / (period + 1);
    const vals: number[] = [];
    let prev: number | null = null;
    for (const c of candles) {
      prev = prev === null ? c.close : c.close * k + prev * (1 - k);
      vals.push(prev);
    }
    return vals;
  };
  const fastE = emaAll(effFast);
  const slowE = emaAll(effSlow);
  const macdLine: Point[] = candles.map((c, i) => ({ time: c.time, value: fastE[i] - slowE[i] })).slice(effSlow - 1);
  const effSignal = Math.max(1, Math.min(signal, macdLine.length));
  const k = 2 / (effSignal + 1);
  let prev: number | null = null;
  const signalLine: Point[] = macdLine.map((p) => {
    prev = prev === null ? p.value : p.value * k + prev * (1 - k);
    return { time: p.time, value: prev };
  });
  const histogram = macdLine.map((p, i) => ({ time: p.time, value: p.value - signalLine[i].value }));
  return { macd: macdLine, signal: signalLine, histogram };
}

export function bollinger(candles: readonly Bar[], period = 20, mult = 2): { upper: Point[]; middle: Point[]; lower: Point[] } {
  // Clamp to the available candle count so a thin window (fewer than
  // `period` candles — e.g. early in a 1D session) still plots a
  // best-effort band instead of going blank until it fills up.
  const effPeriod = Math.max(1, Math.min(period, candles.length));
  const middle = sma(candles, effPeriod);
  const upper: Point[] = [];
  const lower: Point[] = [];
  for (let i = effPeriod - 1; i < candles.length; i++) {
    const slice = candles.slice(i - effPeriod + 1, i + 1);
    const mean = middle[i - effPeriod + 1].value;
    const variance = slice.reduce((acc, c) => acc + (c.close - mean) ** 2, 0) / effPeriod;
    const sd = Math.sqrt(variance);
    upper.push({ time: candles[i].time, value: mean + mult * sd });
    lower.push({ time: candles[i].time, value: mean - mult * sd });
  }
  return { upper, middle, lower };
}
