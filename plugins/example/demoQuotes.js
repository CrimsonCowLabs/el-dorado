// @ts-check
// The example plugin's demo Market Data Source (Plugin API 1.2.0, ADR-0011, #193). It serves
// quotes for one made-up symbol only, so switching the example plugin on never puts a fake
// price on a real ticker: every other symbol is left out of its answer and the core's
// built-in sources (Yahoo, Nasdaq, Finnhub, ...) serve it as usual. Add OTDEMO to a watchlist
// to see it.

/** The only symbol the demo source serves. */
export const DEMO_SYMBOL = "OTDEMO";

const PREVIOUS_CLOSE = 100;
const HOUR_MS = 60 * 60_000;

/** Rounds to cents, so the demo shows ordinary-looking prices. */
const cents = (/** @type {number} */ n) => Math.round(n * 100) / 100;

/**
 * The demo quote at `nowMs`: a price that wobbles up to 5 either side of a 100 previous close
 * over each hour, so a watchlist shows it moving.
 *
 * @param {number} nowMs epoch milliseconds
 * @returns {import("@openterminal/plugin-api").MarketDataQuote}
 */
export function demoQuote(nowMs) {
  const price = cents(PREVIOUS_CLOSE + 5 * Math.sin((2 * Math.PI * nowMs) / HOUR_MS));
  const change = cents(price - PREVIOUS_CLOSE);
  return {
    symbol: DEMO_SYMBOL,
    name: "OpenTerminal demo quote (example plugin)",
    price,
    change,
    changePercent: cents((change / PREVIOUS_CLOSE) * 100),
    previousClose: PREVIOUS_CLOSE,
    currency: "USD",
    time: nowMs,
  };
}

/**
 * The source the example plugin registers: quotes only, and only for DEMO_SYMBOL.
 *
 * @type {import("@openterminal/plugin-api").MarketDataSource}
 */
export const demoQuoteSource = {
  quotes: async (symbols) => symbols.filter((s) => s === DEMO_SYMBOL).map(() => demoQuote(Date.now())),
};
