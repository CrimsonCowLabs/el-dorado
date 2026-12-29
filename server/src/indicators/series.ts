// The maths of the rest of the core's built-in Indicators (#163). Unlike maths.ts (the first set,
// kept as the chart drew it before #162), each function here answers one value per bar, in the
// bars' order, null where it has none, and follows TradingView's built-ins: their Pine
// definitions (the `ta.*` functions in the Pine Script reference) fix the conventions where
// sources differ, such as the seed of a Wilder average or the first bar's true range. The
// differences from TA-Lib are noted where they matter, and reference.test.ts holds each one to
// TA-Lib's own output for a fixed series of Price Bars.

type Bar = { high: number; low: number; close: number; volume: number };

export type Series = (number | null)[];

const isNum = (v: number | null | undefined): v is number => typeof v === "number" && Number.isFinite(v);

/** A value, or null when the division it came from has no answer (0 / 0, say). */
const orNull = (v: number): number | null => (Number.isFinite(v) ? v : null);

/** The simple average of the last `length` values, null until there are `length` in a row. */
export function smaOf(values: readonly (number | null)[], length: number): Series {
  const out: Series = [];
  let sum = 0;
  let run = 0;
  for (let i = 0; i < values.length; i++) {
    const v = values[i];
    if (!isNum(v)) {
      run = 0;
      sum = 0;
      out.push(null);
      continue;
    }
    sum += v;
    run++;
    if (run > length) sum -= values[i - length] as number;
    out.push(run >= length ? sum / length : null);
  }
  return out;
}

/** The weighted average of the last `length` values, the latest weighing `length` and the
 * oldest 1 (Pine's `ta.wma`). */
export function wmaOf(values: readonly (number | null)[], length: number): Series {
  const weights = (length * (length + 1)) / 2;
  return values.map((_, i) => {
    if (i < length - 1) return null;
    let sum = 0;
    for (let j = 0; j < length; j++) {
      const v = values[i - j];
      if (!isNum(v)) return null;
      sum += v * (length - j);
    }
    return sum / weights;
  });
}

/** An exponential average with weight `alpha`, seeded with the simple average of the first
 * `length` values: Pine's `ta.ema` (alpha 2 / (length + 1)) and `ta.rma` (alpha 1 / length,
 * Wilder's smoothing). Leading nulls are skipped; it starts at the `length`th value after them. */
function smoothed(values: readonly (number | null)[], length: number, alpha: number): Series {
  const out: Series = [];
  let prev: number | null = null;
  let seed = 0;
  let count = 0;
  for (const v of values) {
    if (!isNum(v)) {
      out.push(prev === null ? null : prev);
      continue;
    }
    if (prev === null) {
      seed += v;
      count++;
      if (count === length) prev = seed / length;
      out.push(prev);
      continue;
    }
    prev = alpha * v + (1 - alpha) * prev;
    out.push(prev);
  }
  return out;
}

/** Pine's `ta.ema`: alpha 2 / (length + 1), seeded with the simple average of the first `length`. */
export const emaOf = (values: readonly (number | null)[], length: number): Series => smoothed(values, length, 2 / (length + 1));

/** Pine's `ta.rma`, Wilder's smoothing: alpha 1 / length, seeded with the simple average of the first `length`. */
export const rmaOf = (values: readonly (number | null)[], length: number): Series => smoothed(values, length, 1 / length);

/** The highest of the last `length` values (Pine's `ta.highest`). */
export function highestOf(values: readonly number[], length: number): Series {
  return values.map((_, i) => (i < length - 1 ? null : Math.max(...values.slice(i - length + 1, i + 1))));
}

/** The lowest of the last `length` values (Pine's `ta.lowest`). */
export function lowestOf(values: readonly number[], length: number): Series {
  return values.map((_, i) => (i < length - 1 ? null : Math.min(...values.slice(i - length + 1, i + 1))));
}

/** The sum of the last `length` values, null until there are `length` (Pine's `math.sum`). */
export function sumOf(values: readonly (number | null)[], length: number): Series {
  return smaOf(values, length).map((v) => (v === null ? null : v * length));
}

/**
 * Each bar's true range. With `firstBar` (Pine's `ta.tr(true)`, which `ta.atr` uses), the first
 * bar's is its high less its low; without it (`ta.tr`, which the DMI uses) the first has none.
 */
export function trueRange(bars: readonly Bar[], firstBar: boolean): Series {
  return bars.map((b, i) => {
    if (i === 0) return firstBar ? b.high - b.low : null;
    const prev = bars[i - 1].close;
    return Math.max(b.high - b.low, Math.abs(b.high - prev), Math.abs(b.low - prev));
  });
}

/**
 * Average True Range (Pine's `ta.atr`): Wilder's smoothing of the true range, the first bar's
 * included, so its first value is at bar `length` - 1. TA-Lib leaves the first bar out and starts
 * a bar later; the two seeds' difference fades away as the bars go on.
 */
export const atrOf = (bars: readonly Bar[], length: number): Series => rmaOf(trueRange(bars, true), length);

/** The midpoint of the highest high and lowest low of the last `length` bars: a Donchian
 * Channel's basis, and Ichimoku's lines (TA-Lib's MIDPRICE). */
export function midpointOf(bars: readonly Bar[], length: number): Series {
  const high = highestOf(bars.map((b) => b.high), length);
  const low = lowestOf(bars.map((b) => b.low), length);
  return high.map((h, i) => (h === null ? null : (h + (low[i] as number)) / 2));
}

/** Values moved `by` bars later (a positive `by`) or earlier (negative), over `length` slots. */
export function shift(values: readonly (number | null)[], by: number, length = values.length): Series {
  return Array.from({ length }, (_, i) => {
    const from = i - by;
    return from >= 0 && from < values.length ? values[from] : null;
  });
}

/** Pine's `ta.rsi`: Wilder's smoothing of the gains and losses from each close to the next. */
export function rsiOf(values: readonly (number | null)[], length: number): Series {
  const gains: Series = values.map((v, i) => (i === 0 || !isNum(v) || !isNum(values[i - 1]) ? null : Math.max(v - (values[i - 1] as number), 0)));
  const losses: Series = values.map((v, i) => (i === 0 || !isNum(v) || !isNum(values[i - 1]) ? null : Math.max((values[i - 1] as number) - v, 0)));
  const up = rmaOf(gains, length);
  const down = rmaOf(losses, length);
  return up.map((u, i) => {
    const d = down[i];
    if (u === null || d === null) return null;
    // As Pine's: 100 with no losses (even with no gains), 0 with no gains.
    if (d === 0) return 100;
    if (u === 0) return 0;
    return 100 - 100 / (1 + u / d);
  });
}

/** Pine's `ta.stoch`: where `source` closes within the range of the last `length` bars, 0 to 100;
 * none where that range is flat. */
export function stochOf(source: readonly (number | null)[], high: readonly (number | null)[], low: readonly (number | null)[], length: number): Series {
  return source.map((s, i) => {
    if (i < length - 1 || !isNum(s)) return null;
    let hi = -Infinity;
    let lo = Infinity;
    for (let j = i - length + 1; j <= i; j++) {
      const h = high[j];
      const l = low[j];
      if (!isNum(h) || !isNum(l)) return null;
      hi = Math.max(hi, h);
      lo = Math.min(lo, l);
    }
    return orNull((100 * (s - lo)) / (hi - lo));
  });
}

/** The Stochastic: %K, the stochastic of the close over `kLength` bars averaged over
 * `kSmoothing`, and %D, %K averaged over `dSmoothing` (TradingView's "Stochastic"; TA-Lib's STOCH). */
export function stochastic(bars: readonly Bar[], kLength: number, kSmoothing: number, dSmoothing: number): { k: Series; d: Series } {
  const raw = stochOf(bars.map((b) => b.close), bars.map((b) => b.high), bars.map((b) => b.low), kLength);
  const k = smaOf(raw, kSmoothing);
  return { k, d: smaOf(k, dSmoothing) };
}

/** Stoch RSI: the Stochastic of the RSI (TradingView's "Stochastic RSI"). Its %K is TA-Lib's
 * STOCHRSI fastD at a fastD of `kSmoothing`, and its %D that averaged again over `dSmoothing`. */
export function stochRsi(bars: readonly Bar[], rsiLength: number, stochLength: number, kSmoothing: number, dSmoothing: number): { k: Series; d: Series } {
  const r = rsiOf(bars.map((b) => b.close), rsiLength);
  const k = smaOf(stochOf(r, r, r, stochLength), kSmoothing);
  return { k, d: smaOf(k, dSmoothing) };
}

/**
 * TradingView's "Directional Movement Index": +DI and -DI, Wilder's smoothing over `diLength` of
 * each direction's movement against the true range's, and the ADX, Wilder's smoothing over
 * `adxSmoothing` of their difference against their sum. TA-Lib seeds its smoothing with a sum, not
 * an average, so its first values differ; the difference fades away as the bars go on.
 */
export function dmi(bars: readonly Bar[], diLength: number, adxSmoothing: number): { plus: Series; minus: Series; adx: Series } {
  const plusDm: Series = bars.map((b, i) => {
    if (i === 0) return null;
    const up = b.high - bars[i - 1].high;
    const down = bars[i - 1].low - b.low;
    return up > down && up > 0 ? up : 0;
  });
  const minusDm: Series = bars.map((b, i) => {
    if (i === 0) return null;
    const up = b.high - bars[i - 1].high;
    const down = bars[i - 1].low - b.low;
    return down > up && down > 0 ? down : 0;
  });
  const tr = rmaOf(trueRange(bars, false), diLength);
  const plusS = rmaOf(plusDm, diLength);
  const minusS = rmaOf(minusDm, diLength);
  const plus = plusS.map((p, i) => (p === null || !isNum(tr[i]) ? null : orNull((100 * p) / (tr[i] as number))));
  const minus = minusS.map((m, i) => (m === null || !isNum(tr[i]) ? null : orNull((100 * m) / (tr[i] as number))));
  const dx: Series = plus.map((p, i) => {
    const m = minus[i];
    if (p === null || m === null) return null;
    const sum = p + m;
    return Math.abs(p - m) / (sum === 0 ? 1 : sum);
  });
  const adx = rmaOf(dx, adxSmoothing).map((v) => (v === null ? null : 100 * v));
  return { plus, minus, adx };
}

/** Commodity Channel Index (Pine's `ta.cci` of hlc3): how far the typical price is from its
 * average, over 0.015 of its mean deviation; none where the deviation is 0. */
export function cci(bars: readonly Bar[], length: number): Series {
  const typical = bars.map((b) => (b.high + b.low + b.close) / 3);
  const mean = smaOf(typical, length);
  return typical.map((t, i) => {
    const m = mean[i];
    if (m === null) return null;
    let dev = 0;
    for (let j = i - length + 1; j <= i; j++) dev += Math.abs(typical[j] - m);
    return orNull((t - m) / (0.015 * (dev / length)));
  });
}

/** On-Balance Volume (Pine's `ta.obv`): the running sum of each bar's volume, added on an up
 * close and taken off on a down one. It starts at 0; TA-Lib's starts at the first bar's volume. */
export function obv(bars: readonly Bar[]): Series {
  let total = 0;
  return bars.map((b, i) => {
    if (i > 0) total += Math.sign(b.close - bars[i - 1].close) * b.volume;
    return total;
  });
}

/** Money Flow Index (TradingView's "Money Flow Index" of hlc3): the RSI of the typical price
 * weighted by volume, over `length` bars, each counted up or down from the bar before it. As in
 * Pine, the very first bar, with no bar before it, counts as both an up and a down flow, so the
 * first value is at bar `length` - 1; TA-Lib leaves that bar out and starts a bar later, and from
 * there the two agree. */
export function mfi(bars: readonly Bar[], length: number): Series {
  const typical = bars.map((b) => (b.high + b.low + b.close) / 3);
  const flow = (i: number) => typical[i] * bars[i].volume;
  const up: Series = typical.map((t, i) => (i === 0 || t > typical[i - 1] ? flow(i) : 0));
  const down: Series = typical.map((t, i) => (i === 0 || t < typical[i - 1] ? flow(i) : 0));
  const upSum = sumOf(up, length);
  const downSum = sumOf(down, length);
  return upSum.map((u, i) => {
    const d = downSum[i];
    if (u === null || d === null) return null;
    if (d === 0) return u === 0 ? null : 100;
    return 100 - 100 / (1 + u / d);
  });
}

/** Williams %R: where the close is below the highest high of the last `length` bars, 0 to -100;
 * none where that range is flat. */
export function williamsR(bars: readonly Bar[], length: number): Series {
  const high = highestOf(bars.map((b) => b.high), length);
  const low = lowestOf(bars.map((b) => b.low), length);
  return bars.map((b, i) => {
    const h = high[i];
    const l = low[i];
    if (h === null || l === null) return null;
    return orNull((100 * (b.close - h)) / (h - l));
  });
}

/**
 * Parabolic SAR (Pine's `ta.sar`, transcribed from its reference implementation): a stop that
 * trails the price, below it in an uptrend and above in a downtrend, closing in by `increment`
 * more of the distance to the trend's extreme at each new extreme, up to `max`, and flipping to
 * the other side when the price crosses it. Its first value is at the second bar, its trend set
 * by whether that bar closed up.
 */
export function parabolicSar(bars: readonly Bar[], start: number, increment: number, max: number): Series {
  const out: Series = bars.length > 0 ? [null] : [];
  let result = 0;
  let maxMin = 0;
  let acceleration = start;
  let isBelow = false;
  for (let i = 1; i < bars.length; i++) {
    const b = bars[i];
    let isFirstTrendBar = false;
    if (i === 1) {
      if (b.close > bars[0].close) {
        isBelow = true;
        maxMin = b.high;
        result = bars[0].low;
      } else {
        isBelow = false;
        maxMin = b.low;
        result = bars[0].high;
      }
      isFirstTrendBar = true;
      acceleration = start;
    }
    result = result + acceleration * (maxMin - result);
    if (isBelow) {
      if (result > b.low) {
        isFirstTrendBar = true;
        isBelow = false;
        result = Math.max(b.high, maxMin);
        maxMin = b.low;
        acceleration = start;
      }
    } else if (result < b.high) {
      isFirstTrendBar = true;
      isBelow = true;
      result = Math.min(b.low, maxMin);
      maxMin = b.high;
      acceleration = start;
    }
    if (!isFirstTrendBar) {
      if (isBelow) {
        if (b.high > maxMin) {
          maxMin = b.high;
          acceleration = Math.min(acceleration + increment, max);
        }
      } else if (b.low < maxMin) {
        maxMin = b.low;
        acceleration = Math.min(acceleration + increment, max);
      }
    }
    if (isBelow) {
      result = Math.min(result, bars[i - 1].low);
      if (i > 1) result = Math.min(result, bars[i - 2].low);
    } else {
      result = Math.max(result, bars[i - 1].high);
      if (i > 1) result = Math.max(result, bars[i - 2].high);
    }
    out.push(result);
  }
  return out;
}

/**
 * Supertrend (Pine's `ta.supertrend`, transcribed from its reference implementation): bands
 * `factor` ATRs above and below the bar's midpoint (hl2), each held from bar to bar unless the
 * price has closed through it, and the trend: up (the lower band is the line) until a close
 * below the lower band, down (the upper band) until a close above the upper band. It is down
 * until its ATR has a value for the bar before.
 */
export function supertrend(bars: readonly Bar[], atrLength: number, factor: number): { line: Series; up: boolean[] } {
  const atr = atrOf(bars, atrLength);
  const line: Series = [];
  /** Whether the trend is up at each bar (false where there is no line). */
  const up: boolean[] = [];
  let prevUpper: number | null = null;
  let prevLower: number | null = null;
  let prevLine: number | null = null;
  for (let i = 0; i < bars.length; i++) {
    const a = atr[i];
    if (a === null) {
      line.push(null);
      up.push(false);
      continue;
    }
    const b = bars[i];
    const mid = (b.high + b.low) / 2;
    let upper = mid + factor * a;
    let lower = mid - factor * a;
    // Pine holds a band from the bar before at nz(), 0 when it had none; only the very first bar
    // (an ATR length of 1) has no close before it, where Pine's band would be held at 0, so it
    // takes its own there.
    const pl = prevLower ?? 0;
    const pu = prevUpper ?? 0;
    if (i > 0) {
      const prevClose = bars[i - 1].close;
      lower = lower > pl || prevClose < pl ? lower : pl;
      upper = upper < pu || prevClose > pu ? upper : pu;
    }
    let isUp: boolean;
    if (i === 0 || atr[i - 1] === null) isUp = false;
    else if (prevLine === pu) isUp = b.close > upper;
    else isUp = !(b.close < lower);
    const value = isUp ? lower : upper;
    line.push(value);
    up.push(isUp);
    prevUpper = upper;
    prevLower = lower;
    prevLine = value;
  }
  return { line, up };
}
