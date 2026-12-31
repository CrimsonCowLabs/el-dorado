// @ts-check
// The example plugin's demo Market Data Source (Plugin API 1.2.0, ADR-0011, eodgooch/OpenTerminal#193, eodgooch/OpenTerminal#194). It
// serves quotes, Price Bars and option chains for one made-up symbol only, so switching the
// example plugin on never puts a fake price on a real ticker: every other symbol is left out
// of its answer and the core's built-in sources (Yahoo, Nasdaq, Finnhub, ...) serve it as
// usual. Add OTDEMO to a watchlist, a chart or the option chain widget to see it.

/** The only symbol the demo source serves. */
export const DEMO_SYMBOL = "OTDEMO";

const PREVIOUS_CLOSE = 100;
const HOUR_MS = 60 * 60_000;
const DAY_S = 86_400;

/** Rounds to cents, so the demo shows ordinary-looking prices. */
const cents = (/** @type {number} */ n) => Math.round(n * 100) / 100;

/** The demo price at `nowMs`: it wobbles up to 5 either side of 100 over each hour. */
const priceAt = (/** @type {number} */ nowMs) => cents(PREVIOUS_CLOSE + 5 * Math.sin((2 * Math.PI * nowMs) / HOUR_MS));

/**
 * The demo quote at `nowMs`: a price that wobbles up to 5 either side of a 100 previous close
 * over each hour, so a watchlist shows it moving.
 *
 * @param {number} nowMs epoch milliseconds
 * @returns {import("@crimsoncowlabs/el-dorado-plugin-api").MarketDataQuote}
 */
export function demoQuote(nowMs) {
  const price = priceAt(nowMs);
  const change = cents(price - PREVIOUS_CLOSE);
  return {
    symbol: DEMO_SYMBOL,
    name: "El Dorado demo quote (example plugin)",
    price,
    change,
    changePercent: cents((change / PREVIOUS_CLOSE) * 100),
    previousClose: PREVIOUS_CLOSE,
    currency: "USD",
    time: nowMs,
  };
}

const STEP_S = { "1m": 60, "5m": 300, "1h": 3600, "1d": DAY_S };
/** How far back the demo's bars go: five years is plenty for a demo. */
const HISTORY_S = 5 * 365 * DAY_S;

/**
 * The demo Price Bars for a request at `nowMs`: one bar per step in the range, weekdays only
 * (intraday bars within 14:30-21:00 UTC), each opening and closing on the demo price at its
 * start and end, no further back than five years.
 *
 * @param {import("@crimsoncowlabs/el-dorado-plugin-api").MarketDataBarsRequest} request
 * @param {number} nowMs epoch milliseconds
 * @returns {import("@crimsoncowlabs/el-dorado-plugin-api").MarketDataBar[]}
 */
export function demoBars(request, nowMs) {
  const step = STEP_S[request.interval];
  const nowS = Math.floor(nowMs / 1000);
  const end = Math.min(request.to ?? Infinity, nowS + 1);
  const first = Math.ceil(Math.max(request.from, nowS - HISTORY_S) / step) * step;
  /** @type {import("@crimsoncowlabs/el-dorado-plugin-api").MarketDataBar[]} */
  const bars = [];
  for (let t = first; t < end; t += step) {
    const weekday = new Date(t * 1000).getUTCDay();
    if (weekday === 0 || weekday === 6) continue;
    const secondOfDay = t % DAY_S;
    if (step < DAY_S && (secondOfDay < 14.5 * 3600 || secondOfDay >= 21 * 3600)) continue;
    const open = priceAt(t * 1000);
    const close = priceAt(Math.min(t + step, nowS) * 1000);
    bars.push({ time: t, open, high: Math.max(open, close) + 0.5, low: Math.min(open, close) - 0.5, close, volume: 1_000 });
  }
  return bars;
}

/**
 * `count` Fridays `gap` weeks apart, the first at least a week after `nowMs`, as YYYY-MM-DD.
 * @param {number} nowMs @param {number} count @param {number} gap
 */
function fridays(nowMs, count, gap) {
  const d = new Date(nowMs + 7 * DAY_S * 1000);
  d.setUTCDate(d.getUTCDate() + ((5 - d.getUTCDay() + 7) % 7));
  return Array.from({ length: count }, (_, i) =>
    new Date(d.getTime() + i * gap * 7 * DAY_S * 1000).toISOString().slice(0, 10)
  );
}

/**
 * The demo option chain at `nowMs`: strikes 90 to 110 around the demo price, for the asked
 * expiration (or the nearest of three), each contract with made-up but plausible greeks, so
 * the option chain widget shows its greek columns. Null for an expiration it doesn't list.
 *
 * @param {import("@crimsoncowlabs/el-dorado-plugin-api").MarketDataOptionChainRequest} request
 * @param {number} nowMs epoch milliseconds
 * @returns {import("@crimsoncowlabs/el-dorado-plugin-api").MarketDataOptionChain | null}
 */
export function demoOptionChain(request, nowMs) {
  const expirationDates = fridays(nowMs, 3, 4);
  const expiration = request.expiry ?? expirationDates[0];
  if (!expirationDates.includes(expiration)) return null;
  const spot = priceAt(nowMs);
  const years = Math.max((Date.parse(expiration) - nowMs) / (365 * DAY_S * 1000), 1 / 365);
  const iv = 0.3;
  /** @param {number} strike @param {"call" | "put"} type */
  const contract = (strike, type) => {
    // A smooth stand-in for N(d1), not a pricing model: it only has to look right.
    const moneyness = Math.log(spot / strike) / (iv * Math.sqrt(years));
    const callDelta = 1 / (1 + Math.exp(-1.7 * moneyness));
    const delta = type === "call" ? callDelta : callDelta - 1;
    const intrinsic = Math.max(type === "call" ? spot - strike : strike - spot, 0);
    const mid = cents(intrinsic + spot * iv * Math.sqrt(years) * 0.4 * Math.exp(-moneyness * moneyness / 2));
    return {
      strike,
      bid: cents(Math.max(mid - 0.05, 0.01)),
      ask: cents(mid + 0.05),
      lastPrice: mid,
      volume: 100,
      openInterest: 1_000,
      inTheMoney: intrinsic > 0,
      delta: Math.round(delta * 1000) / 1000,
      gamma: Math.round((callDelta * (1 - callDelta) * 1.7) / (spot * iv * Math.sqrt(years)) * 10_000) / 10_000,
      theta: cents((-spot * iv * 0.2) / Math.sqrt(years) / 365),
      vega: cents(spot * Math.sqrt(years) * 0.004),
      impliedVolatility: iv,
    };
  };
  const strikes = [90, 95, 100, 105, 110];
  return {
    symbol: DEMO_SYMBOL,
    underlyingPrice: spot,
    expirationDates,
    expiration,
    calls: strikes.map((k) => contract(k, "call")),
    puts: strikes.map((k) => contract(k, "put")),
    // Made up at the moment it is asked for, so it doesn't lag: real-time (Plugin API 2.12.0, #189).
    // Left out, the core would label it delayed.
    delayed: false,
  };
}

/**
 * The source the example plugin registers: quotes, Price Bars and option chains, only ever for
 * DEMO_SYMBOL. Its chains answer null for every other symbol, so the next source in the Market
 * Data Source order serves them; `optionChains` is required of every source (Plugin API 2.12.0, #189).
 *
 * @type {import("@crimsoncowlabs/el-dorado-plugin-api").MarketDataSource}
 */
export const demoMarketDataSource = {
  quotes: async (symbols) => symbols.filter((s) => s === DEMO_SYMBOL).map(() => demoQuote(Date.now())),
  priceBars: async (request) => (request.symbol === DEMO_SYMBOL ? demoBars(request, Date.now()) : []),
  optionChains: async (request) => (request.symbol === DEMO_SYMBOL ? demoOptionChain(request, Date.now()) : null),
};
