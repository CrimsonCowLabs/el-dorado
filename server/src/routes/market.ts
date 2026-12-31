import { Router } from "express";
import { cached, cacheGet, cacheStore, staleGet } from "../cache.js";
import { withFallback } from "../providers/registry.js";
import * as yahoo from "../providers/yahoo.js";
import * as stooq from "../providers/stooq.js";
import * as nasdaq from "../providers/nasdaq.js";
import * as fred from "../providers/fred.js";
import * as ecb from "../providers/ecb.js";
import * as tradingview from "../providers/tradingview.js";
import * as coingecko from "../providers/coingecko.js";
import * as binance from "../providers/binance.js";
import * as kraken from "../providers/kraken.js";
import * as news from "../providers/news.js";
import * as econcalendar from "../providers/econcalendar.js";
import * as finra from "../providers/finra.js";
import * as secedgar from "../providers/secedgar.js";
import * as finnhub from "../providers/finnhub.js";
import { annotateChainWithDelta } from "../optionGreeks.js";
import {
  findCreditSpreadCandidates,
  isWithinDteWindow,
  excludeHeldPositions,
  type CreditSpreadCandidate,
} from "../creditSpreadScanner.js";
import { mapWithConcurrency } from "../concurrency.js";
import { currentUser, requireApiKey } from "../auth.js";
import { heldCreditSpreadPairs } from "../positions.js";
import { readLatestUniverseScan } from "../universeScanCache.js";
import universe from "../data/sp500-nasdaq100.json" with { type: "json" };
import { db } from "../db.js";
import {
  isChartWindow,
  isVix,
  NoIntervalBarsError,
  NoPriceDataError,
  priceHistory,
  windowAt,
  type PriceHistoryService,
} from "../priceHistory.js";
import { parseChartSymbol, spreadErrorBody, spreadOf, spreadQuote, SpreadError, type Spread } from "../spreads.js";
import {
  marketDataSourceRegistry,
  optionChainFromSources,
  quotesFromSources,
  type SourcedOptionChain,
} from "../plugins/marketDataSources.js";

// The today-bar and market-hours helpers moved to the price-history service
// (issue eodgooch/OpenTerminal#157); re-exported so existing importers (scheduler.ts) keep working.
export {
  appendTodaysBar,
  marketLikelyOpenedToday,
  missingTodaysBar,
} from "../priceHistory.js";

export const marketRouter = Router();

const QUOTE_TTL = 1_000;
const NEWS_TTL = 60_000;

function fail(req: any, res: any, err: unknown) {
  const detail = err instanceof Error ? err.message : String(err);
  console.error("[market]", req.path, detail);
  res.status(502).json({ error: "All data providers are temporarily unavailable. Try again shortly." });
}

// ---- VIX: served from FRED (daily close), since it's an index rather than a
// tradable stock/ETF — Nasdaq's stock API doesn't carry it, and routing it
// through Yahoo would make it depend on Yahoo's flaky rate limits for no reason.

async function vixQuote(): Promise<yahoo.Quote> {
  const points = await fred.series("VIXCLS", 5);
  if (points.length === 0) throw new Error("fred: no VIX data");
  const last = points[points.length - 1];
  const prev = points.length > 1 ? points[points.length - 2] : null;
  const price = last.value;
  const previousClose = prev?.value ?? null;
  const change = previousClose !== null ? price - previousClose : null;
  const changePercent = previousClose ? (change! / previousClose) * 100 : null;
  return {
    symbol: "^VIX",
    name: "CBOE Volatility Index",
    price,
    change,
    changePercent,
    open: null,
    high: null,
    low: null,
    previousClose,
    bid: null,
    ask: null,
    volume: null,
    avgVolume: null,
    marketCap: null,
    pe: null,
    eps: null,
    dividendYield: null,
    week52High: null,
    week52Low: null,
    beta: null,
    sharesOutstanding: null,
    currency: "USD",
    exchange: "CBOE",
    marketState: null,
    time: null,
    source: "fred",
  };
}

// ---- quotes (per-symbol cache, so overlapping widgets share one fetch) ----

/**
 * Resolve quotes for a symbol list, reusing a per-symbol cache across every
 * caller (single quote widget, watchlist, screener, heatmap all share hits).
 * Switched-on plugins' Market Data Sources are asked first (ADR-0011); among
 * the built-ins, Nasdaq's public quote API is primary (no key, generous limits); Yahoo and
 * Stooq are fallbacks. A symbol that fails everywhere still falls back to
 * its last-known value instead of failing the whole batch.
 *
 * Fan-out bound: the /quotes route caps `symbols` at 150, so a single call
 * here does at most ~150 crypto lookups (only for recognized crypto symbols,
 * mutually exclusive with the stages below) + up to 300 Nasdaq calls (2 per
 * miss) + 1 batched Yahoo call + up to FALLBACK_PER_SYMBOL_CAP per-symbol
 * Yahoo chart calls + up to FALLBACK_PER_SYMBOL_CAP Stooq calls + up to
 * FALLBACK_PER_SYMBOL_CAP Finnhub calls (no-op if FINNHUB_API_KEY isn't set)
 * + 1 batched TradingView call. Repetition beyond that is bounded by
 * marketRouter's per-IP rate limit (see index.ts).
 */
const FALLBACK_PER_SYMBOL_CAP = 20;
// Symbols currently being fetched upstream, shared by every concurrent
// getQuotes caller: the watchlist, portfolio, macro, recap and live-price
// polls (plus other tabs) asking for the same symbol at once cost one
// upstream fetch, not one per widget/endpoint.
const quotesInflight = new Map<string, Promise<yahoo.Quote | undefined>>();

// Exported so the AI assistant's get_quote Tool Call (llm/marketTools.ts) can reuse
// this exact provider-fallback waterfall for a single on-demand symbol lookup, instead
// of re-implementing it -- the same reuse pattern as tools.ts's search_news wrapping
// providers/news.ts.
export async function getQuotes(symbols: string[]): Promise<yahoo.Quote[]> {
  const bySymbol = await getQuotesBySymbol(symbols);
  return symbols.map((s) => bySymbol.get(s)).filter((q): q is yahoo.Quote => q !== undefined);
}

/** Same as getQuotes, keyed by the symbol each quote was requested as
 * (a provider may report a different symbol string, e.g. VIX -> ^VIX). With `lastKnown: false`,
 * a symbol every source fails is left out rather than given its last-known quote, as the Price
 * Alert checks (#165) want: an alert never fires on a price that isn't live. */
export async function getQuotesBySymbol(
  symbols: string[],
  options: { lastKnown?: boolean } = {}
): Promise<Map<string, yahoo.Quote>> {
  // A Spread (#210) is quoted from its symbols' quotes, fetched with the rest, and only when
  // every one of them has a price (spreads.ts's spreadQuote()).
  // A lone symbol in brackets, `(AAPL)`, is quoted as that symbol, as its bars are.
  const spreads = new Map<string, Spread>();
  const bracketed = new Map<string, string>();
  for (const sym of symbols) {
    let read: ReturnType<typeof parseChartSymbol> | null = null;
    try {
      read = parseChartSymbol(sym);
    } catch {
      // Not an expression it can read: asked for as it is, as before #210.
    }
    if (read?.spread) spreads.set(sym, read.spread);
    else if (read && read.symbol !== sym.trim().toUpperCase()) bracketed.set(sym, read.symbol);
  }
  if (spreads.size === 0 && bracketed.size === 0) return tickerQuotesBySymbol(symbols, options);
  const tickers = new Set(symbols.filter((s) => !spreads.has(s)).map((s) => bracketed.get(s) ?? s));
  for (const spread of spreads.values()) for (const s of spread.symbols) tickers.add(s);
  const quotes = await tickerQuotesBySymbol([...tickers], options);
  const out = new Map<string, yahoo.Quote>();
  for (const sym of symbols) {
    const spread = spreads.get(sym);
    const q = spread ? spreadQuote(spread, quotes) : quotes.get(bracketed.get(sym) ?? sym);
    if (q) out.set(sym, q);
  }
  return out;
}

async function tickerQuotesBySymbol(
  symbols: string[],
  { lastKnown = true }: { lastKnown?: boolean } = {}
): Promise<Map<string, yahoo.Quote>> {
  // A quote a plugin's Market Data Source served is never served from the cache once that
  // plugin is switched off (ADR-0011): it counts as a miss, fresh or last-known.
  const cachedQuote = (get: typeof cacheGet, sym: string) => {
    const q = get<yahoo.Quote>(`quote:${sym}`);
    return q && !marketDataSourceRegistry.isFromSwitchedOffSource(q) ? q : undefined;
  };
  const fresh = new Map<string, yahoo.Quote>();
  const missing: string[] = [];
  for (const sym of symbols) {
    const hit = cachedQuote(cacheGet, sym);
    if (hit) fresh.set(sym, hit);
    else missing.push(sym);
  }
  if (missing.length === 0) return fresh;

  const waits = new Map<string, Promise<yahoo.Quote | undefined>>();
  const toFetch: string[] = [];
  for (const sym of new Set(missing)) {
    const pending = quotesInflight.get(sym);
    if (pending) waits.set(sym, pending);
    else toFetch.push(sym);
  }
  if (toFetch.length > 0) {
    const batch = fetchQuotesUpstream(toFetch);
    for (const sym of toFetch) {
      const p: Promise<yahoo.Quote | undefined> = batch
        .then((m) => m.get(sym))
        .catch(() => undefined)
        .finally(() => {
          if (quotesInflight.get(sym) === p) quotesInflight.delete(sym);
        });
      quotesInflight.set(sym, p);
      waits.set(sym, p);
    }
  }
  const fetched = new Map<string, yahoo.Quote | undefined>();
  await Promise.all([...waits].map(async ([sym, p]) => fetched.set(sym, await p)));

  const out = new Map<string, yahoo.Quote>();
  for (const sym of symbols) {
    const q = fresh.get(sym) ?? fetched.get(sym) ?? (lastKnown ? cachedQuote(staleGet, sym) : undefined);
    if (q) out.set(sym, q);
  }
  return out;
}

/** The provider waterfall for symbols with no fresh cached quote. Caches every
 * quote it resolves; callers go through getQuotes so concurrent requests share it. */
async function fetchQuotesUpstream(missing: string[]): Promise<Map<string, yahoo.Quote>> {
  const fetched = new Map<string, yahoo.Quote>();
  let remaining = missing;

  // Switched-on plugins' Market Data Sources come first (Plugin API 1.2.0, ADR-0011); the
  // built-in sources below take over for every symbol they don't serve.
  const pluginSources = marketDataSourceRegistry.quoteSources();
  if (pluginSources.length > 0) {
    for (const [sym, q] of await quotesFromSources(pluginSources, remaining)) fetched.set(sym, q);
    remaining = remaining.filter((s) => !fetched.has(s));
  }

  const cryptoSymbols = remaining.filter((s) => binance.CRYPTO_SYMBOLS.has(s));
  if (cryptoSymbols.length > 0) {
    const results = await Promise.allSettled(cryptoSymbols.map((s) => binance.quote(s)));
    results.forEach((r, i) => {
      if (r.status === "fulfilled") fetched.set(cryptoSymbols[i], r.value);
    });
    remaining = remaining.filter((s) => !fetched.has(s));
  }

  const vixSymbols = remaining.filter((s) => isVix(s));
  if (vixSymbols.length > 0) {
    const results = await Promise.allSettled(vixSymbols.map(() => vixQuote()));
    results.forEach((r, i) => {
      if (r.status === "fulfilled") fetched.set(vixSymbols[i], r.value);
    });
    remaining = remaining.filter((s) => !fetched.has(s));
  }

  const nasdaqResults = await Promise.allSettled(remaining.map((s) => nasdaq.quote(s)));
  nasdaqResults.forEach((r, i) => {
    if (r.status === "fulfilled") fetched.set(remaining[i], r.value);
  });
  remaining = remaining.filter((s) => !fetched.has(s));

  if (remaining.length > 0) {
    try {
      const rows = await yahoo.quotes(remaining);
      for (const q of rows) fetched.set(q.symbol, q);
      remaining = remaining.filter((s) => !fetched.has(s));
    } catch {
      // fall through to chart-based per-symbol fetch below
    }
  }

  if (remaining.length > 0) {
    const batch = remaining.slice(0, FALLBACK_PER_SYMBOL_CAP);
    const results = await Promise.allSettled(batch.map((s) => yahoo.quoteFromChart(s)));
    results.forEach((r, i) => {
      if (r.status === "fulfilled") fetched.set(batch[i], r.value);
    });
    remaining = remaining.filter((s) => !fetched.has(s));
  }

  if (remaining.length > 0) {
    const batch = remaining.slice(0, FALLBACK_PER_SYMBOL_CAP);
    const results = await Promise.allSettled(batch.map((s) => stooq.quote(s)));
    results.forEach((r, i) => {
      if (r.status === "fulfilled") fetched.set(batch[i], r.value);
    });
    remaining = remaining.filter((s) => !fetched.has(s));
  }

  // Best-effort last resort: key-gated (throws immediately if FINNHUB_API_KEY
  // isn't set, which Promise.allSettled just records as a rejection here), so
  // this stage is a no-op rather than a hard failure when no key is configured.
  if (remaining.length > 0) {
    const batch = remaining.slice(0, FALLBACK_PER_SYMBOL_CAP);
    const results = await Promise.allSettled(batch.map((s) => finnhub.quote(s)));
    results.forEach((r, i) => {
      if (r.status === "fulfilled") fetched.set(batch[i], r.value);
    });
  }

  // Fill gaps Nasdaq's quote endpoints don't cover (open, P/E, EPS, dividend
  // yield, beta, shares outstanding) from TradingView's public scanner API,
  // in one batched request for every quote that resolved an exchange.
  const needsFundamentals = [...fetched.values()].filter((q) => q.exchange && q.pe === null);
  if (needsFundamentals.length > 0) {
    try {
      const fundamentals = await tradingview.scanFundamentals(
        needsFundamentals.map((q) => ({ symbol: q.symbol, exchange: q.exchange }))
      );
      for (const q of needsFundamentals) {
        const f = fundamentals.get(q.symbol);
        if (!f) continue;
        q.open = q.open ?? f.open;
        q.pe = q.pe ?? f.pe;
        q.eps = q.eps ?? f.eps;
        q.dividendYield = q.dividendYield ?? f.dividendYield;
        q.beta = q.beta ?? f.beta;
        q.sharesOutstanding = q.sharesOutstanding ?? f.sharesOutstanding;
      }
    } catch {
      // best-effort enrichment only — never fails the quote request
    }
  }

  for (const [sym, q] of fetched) cacheStore(`quote:${sym}`, q, QUOTE_TTL);
  return fetched;
}

marketRouter.get("/quotes", async (req, res) => {
  const symbols = String(req.query.symbols ?? "")
    .split(",")
    .map((s) => s.trim().toUpperCase())
    .filter(Boolean)
    .slice(0, 150);
  if (symbols.length === 0) return res.status(400).json({ error: "symbols required" });
  try {
    // keyed=1 (used by the web QuoteHub's batched poll) returns
    // { [requestedSymbol]: Quote } so a batch can be mapped back reliably.
    if (req.query.keyed === "1") {
      const bySymbol = await getQuotesBySymbol(symbols);
      if (bySymbol.size === 0) throw new Error("no quotes from any provider");
      return res.json(Object.fromEntries(bySymbol));
    }
    const data = await getQuotes(symbols);
    if (data.length === 0) throw new Error("no quotes from any provider");
    res.json(data);
  } catch (err) {
    fail(req, res, err);
  }
});

// ---- history / candles ----

/** When the served candles were last fetched from a provider (ISO 8601). */
export const HISTORY_AS_OF_HEADER = "X-Data-As-Of";
/** "true" when the candles are older than the window's normal freshness:
 * every provider failed and stored or last-known bars were served. */
export const HISTORY_STALE_HEADER = "X-Data-Stale";
/** Sent only when warmup bars were asked for (eodgooch/OpenTerminal#224): the time (epoch
 * seconds) of the first bar inside the Chart Window. The bars before it are
 * warmup bars, for the chart's indicators only. */
export const HISTORY_WINDOW_START_HEADER = "X-Window-Start";

/** How many older Price Bars GET /history?before= serves when `bars` isn't given (#158). */
export const DEFAULT_BARS_BEFORE = 500;

marketRouter.get("/history/:symbol", async (req, res) => {
  const symbol = req.params.symbol.toUpperCase();
  const range = String(req.query.range ?? "6M");
  // The Bar Interval to serve the Chart Window at (#159): left out, the window's own; 1m on
  // 1D, 30m on 5D and 4h on 1M.
  const interval = req.query.interval === undefined ? undefined : String(req.query.interval);
  const rangeKey = interval === undefined ? range : windowAt(range, interval);
  if (rangeKey === null) return res.status(400).json({ error: `interval ${interval} isn't served on range ${range}` });
  // Which Market Sessions an intraday window shows (eodgooch/OpenTerminal#215): `core` (regular
  // hours) by default, so every Chart Window reads as it did before, or `all`.
  const sessions = String(req.query.sessions ?? "core");
  if (sessions !== "core" && sessions !== "all") {
    return res.status(400).json({ error: 'sessions must be "core" or "all"' });
  }
  // How many Price Bars from before the window to serve as warmup for the
  // chart's indicators (eodgooch/OpenTerminal#224). Opt-in: without it (or with 0) the response is
  // what it was before. The service caps it at MAX_WARMUP_BARS.
  const warmupRaw = String(req.query.warmup ?? "0");
  if (!/^\d+$/.test(warmupRaw)) {
    return res.status(400).json({ error: "warmup must be a whole number of bars, 0 or more" });
  }
  const warmup = Number(warmupRaw);
  // Older Price Bars, for a chart scrolled left past the ones it has (#158): up to `bars` at
  // the Chart Window's Bar Interval, all before `before` (UTC epoch seconds), as a bare
  // array, oldest first. Fewer than asked means the symbol's history starts there.
  if (req.query.before !== undefined) {
    const beforeRaw = String(req.query.before);
    const barsRaw = String(req.query.bars ?? String(DEFAULT_BARS_BEFORE));
    if (!/^\d+$/.test(beforeRaw)) return res.status(400).json({ error: "before must be UTC epoch seconds" });
    if (!/^\d+$/.test(barsRaw) || Number(barsRaw) < 1) {
      return res.status(400).json({ error: "bars must be a whole number of bars, 1 or more" });
    }
    if (!isChartWindow(rangeKey)) return res.status(400).json({ error: `unknown range ${range}` });
    try {
      res.json(await priceHistory.getBarsBefore(symbol, rangeKey, Number(beforeRaw), Number(barsRaw), sessions));
    } catch (err) {
      if (err instanceof SpreadError) return res.status(400).json(spreadErrorBody(err));
      fail(req, res, err);
    }
    return;
  }
  try {
    const { candles: data, asOf, stale, windowStart, emptyWindow } =
      warmup > 0
        ? await priceHistory.getHistoryWithFreshness(symbol, rangeKey, sessions, warmup)
        : sessions === "all"
        ? await priceHistory.getHistoryWithFreshness(symbol, rangeKey, "all")
        : await priceHistory.getHistoryWithFreshness(symbol, rangeKey);
    // An empty window (YTD before the year's first trading bar, eodgooch/OpenTerminal#230) is
    // expected and served as an empty array; no history at all is an error.
    if (Array.isArray(data) && data.length === 0 && !emptyWindow && spreadOf(symbol)) {
      // A Spread's symbols each have bars, but none at the same times (#210).
      return res.status(404).json({ error: `${symbol}: its symbols have no Price Bars at the same times.`, code: NO_PRICE_DATA_CODE });
    }
    if (!Array.isArray(data) || (data.length === 0 && !emptyWindow)) throw new Error("empty history from all providers");
    // Freshness travels in headers so the body stays the bare candle array
    // every existing caller reads (issue eodgooch/OpenTerminal#162, ADR-0009).
    if (asOf !== null) res.set(HISTORY_AS_OF_HEADER, new Date(asOf).toISOString());
    res.set(HISTORY_STALE_HEADER, String(stale));
    if (warmup > 0 && windowStart !== undefined) res.set(HISTORY_WINDOW_START_HEADER, String(windowStart));
    res.json(data);
  } catch (err) {
    if (err instanceof SpreadError) return res.status(400).json(spreadErrorBody(err));
    if (err instanceof NoIntervalBarsError) {
      return res.status(404).json({
        error: `None of ${symbol}'s sources serves ${err.interval} Price Bars.`,
        code: err.code,
      });
    }
    fail(req, res, err);
  }
});

/**
 * A chart's symbol as typed, read on the server (#210): `{ symbol, spread }`, `symbol` the
 * plain symbol upper-cased or the Spread's normalized expression, and `spread` that
 * expression's `{ expression, symbols }` or null for a plain symbol. An expression that can't be
 * read answers 400 with why. The chart's symbol search asks before charting what was typed.
 */
marketRouter.get("/spread", (req, res) => {
  const raw = String(req.query.expression ?? "");
  if (!raw.trim()) return res.status(400).json({ error: "Type a symbol or an expression: ?expression=AAPL/SPY." });
  try {
    const { symbol, spread } = parseChartSymbol(raw);
    res.json({ symbol, spread: spread && { expression: spread.expression, symbols: spread.symbols } });
  } catch (err) {
    if (err instanceof SpreadError) return res.status(400).json(spreadErrorBody(err));
    throw err;
  }
});

/** The `code` of GET /daily-history's 404 for a symbol with no Price Bars at all (#147). */
export const NO_PRICE_DATA_CODE = "no_price_data";
/** The `code` of GET /daily-history's 502 when every provider failed and nothing is stored. */
export const PRICE_DATA_UNAVAILABLE_CODE = "unavailable";

/** A `from` of GET /daily-history: a date (YYYY-MM-DD, its UTC midnight) or UTC epoch
 * seconds; absent, 0, the symbol's whole history. Null when it is neither. */
export function parseDailyFrom(raw: unknown): number | null {
  if (raw === undefined || raw === "") return 0;
  const text = String(raw);
  if (/^\d+$/.test(text)) return Number(text);
  if (/^\d{4}-\d{2}-\d{2}$/.test(text)) {
    const ms = Date.parse(`${text}T00:00:00Z`);
    return Number.isFinite(ms) && new Date(ms).toISOString().startsWith(text) ? Math.max(0, ms / 1000) : null;
  }
  return null;
}

/**
 * A symbol's daily Price Bars for its whole history, or from `from` (#147): opt-in, beside
 * /history, whose 5Y and MAX Chart Windows are weekly and monthly bars. One bar per trading
 * day, keyed to UTC midnight, oldest first, as a bare array with /history's freshness
 * headers. Read from the stored daily series, backfilled once on the first request that
 * reaches further back than it holds. A symbol with no Price Bars answers 404 with `code`
 * "no_price_data"; every provider failing with nothing stored answers 502 with `code`
 * "unavailable". Plugins read it through the Plugin API's `dailyPriceBars` (2.12.0).
 */
marketRouter.get("/daily-history/:symbol", async (req, res) => {
  const symbol = req.params.symbol.toUpperCase();
  const from = parseDailyFrom(req.query.from);
  if (from === null) {
    return res.status(400).json({ error: "from must be a date (YYYY-MM-DD) or UTC epoch seconds" });
  }
  try {
    const { candles, asOf, stale } = await priceHistory.getFullDailyHistory(symbol, from);
    if (asOf !== null) res.set(HISTORY_AS_OF_HEADER, new Date(asOf).toISOString());
    res.set(HISTORY_STALE_HEADER, String(stale));
    res.json(candles);
  } catch (err) {
    if (err instanceof SpreadError) return res.status(400).json(spreadErrorBody(err));
    if (err instanceof NoPriceDataError) {
      return res.status(404).json({ error: `No price data for ${symbol}.`, code: NO_PRICE_DATA_CODE });
    }
    console.error("[market]", req.path, err instanceof Error ? err.message : String(err));
    res.status(502).json({
      error: "All data providers are temporarily unavailable. Try again shortly.",
      code: PRICE_DATA_UNAVAILABLE_CODE,
    });
  }
});

// ---- search ----

marketRouter.get("/search", async (req, res) => {
  const q = String(req.query.q ?? "").trim();
  if (!q) return res.json([]);
  try {
    const data = await cached(`search:${q.toLowerCase()}`, 300_000, () =>
      withFallback([
        ["tradingview", () => tradingview.search(q)],
        ["yahoo", () => yahoo.search(q)],
      ])
    );
    res.json(data);
  } catch (err) {
    fail(req, res, err);
  }
});

// ---- news ----

marketRouter.get("/news", async (req, res) => {
  const symbol = req.query.symbol ? String(req.query.symbol).toUpperCase() : null;
  try {
    const data = await cached(`news:${symbol ?? "top"}`, NEWS_TTL, async () => {
      const scope = symbol ? "symbol" : "global";
      const sources = news.NEWS_SOURCES.filter((s) => s.scope === scope);
      const lists = await Promise.allSettled(
        sources.map((s) => (s.scope === "symbol" ? s.fetch(symbol as string) : s.fetch()))
      );
      const ok = lists.filter((r) => r.status === "fulfilled").map((r) => (r as any).value);
      if (ok.length === 0) throw new Error("all news sources failed");
      return news.dedupe(ok).slice(0, 40);
    });
    res.json(data);
  } catch (err) {
    fail(req, res, err);
  }
});

// ---- economic calendar (Fed / ECB / CPI / NFP with forecast + actual) ----

marketRouter.get("/econ-calendar", async (req, res) => {
  try {
    const data = await cached("econ-calendar", 900_000, () => econcalendar.weeklyEvents());
    res.json(data);
  } catch (err) {
    fail(req, res, err);
  }
});

// ---- options ----

// Fallback risk-free rate for Black-Scholes delta when FRED is briefly
// unavailable (riskFreeRate() returns null) -- a reasonable recent 3-month
// T-bill level, so option delta can still be computed rather than failing
// the whole chain request.
const DEFAULT_RISK_FREE_RATE = 0.04;

/** FRED's risk-free rate, or DEFAULT_RISK_FREE_RATE when FRED is down: what option greeks are worked out at. */
export async function riskFreeRateOrDefault(): Promise<number> {
  return (await fred.riskFreeRate().catch(() => null)) ?? DEFAULT_RISK_FREE_RATE;
}

// Exported so the AI assistant's get_option_chain Tool Call (llm/marketTools.ts) can
// reuse this exact nasdaq/yahoo fallback (and its cache) for an on-demand symbol
// lookup, instead of re-implementing it -- same reuse pattern as getQuotes above.
//
// Cached per symbol, not per (symbol, expiry) (issue eodgooch/OpenTerminal#126): Nasdaq returns every
// expiry to +60 days in one response, so the front-month lookup and each dated
// lookup within the TTL all select from one upstream request. The key prefix
// differs from the old per-expiry `options:` keys on purpose: entries persisted
// under those hold the old single-expiry shape and must never be read as a set.
//
// A switched-on plugin's Market Data Source is asked first (Plugin API 1.2.0, ADR-0011,
// eodgooch/OpenTerminal#194), unless `bulk` is set: bulk features (the universe scan) stay on the built-in
// sources. Its rows keep the greeks it gave; a missing delta is worked out like any other.
//
// The chain names the source that served it and whether it is delayed (#189, ADR-0029): a
// plugin's `plugin:<id>`, delayed unless it said otherwise, else the free fallbacks in their
// order, `nasdaq` then `yahoo`, both always delayed.
export async function getOptionChain(
  symbol: string,
  expiry?: string,
  { bulk = false }: { bulk?: boolean } = {}
): Promise<SourcedOptionChain> {
  const pluginSources = bulk ? [] : marketDataSourceRegistry.optionChainSources();
  if (pluginSources.length > 0) {
    const [chain, riskFreeRate] = await Promise.all([
      optionChainFromSources(pluginSources, expiry === undefined ? { symbol } : { symbol, expiry }),
      riskFreeRateOrDefault(),
    ]);
    if (chain) return annotateChainWithDelta(chain, riskFreeRate);
  }
  // Keyed `option-chain-sets:` since #189, when the set began naming its source: a set cached
  // under the earlier `option-chains:` key names none.
  const [set, riskFreeRate] = await Promise.all([
    cached(`option-chain-sets:${symbol}`, 60_000, () =>
      withFallback<FallbackOptionChainSet>([
        ["nasdaq", async () => ({ ...(await nasdaq.optionChainSet(symbol)), source: "nasdaq" })],
        [
          "yahoo",
          async () => {
            // Yahoo returns only its front month's rows (the requested expiry is
            // never passed to it), so the set holds that one expiry and a dated
            // lookup for any other expiry gets the front month back -- which
            // scanSymbolForCandidates detects via selectedDate and skips.
            const y = await yahoo.options(symbol);
            const isoDate = (d: number) => new Date(d * 1000).toISOString().slice(0, 10);
            const front = y.selectedDate ? isoDate(y.selectedDate) : null;
            return {
              symbol: y.symbol,
              underlyingPrice: y.underlyingPrice,
              expirationDates: y.expirationDates.map(isoDate),
              defaultDate: front,
              chains: front ? { [front]: { calls: y.calls, puts: y.puts } } : {},
              source: "yahoo",
            };
          },
        ],
      ])
    ),
    riskFreeRateOrDefault(),
  ]);
  return annotateChainWithDelta({ ...nasdaq.selectExpiry(set, expiry), source: set.source, delayed: true }, riskFreeRate);
}

/** Every expiry's rows from one of the free fallbacks, and which one served them (#189). */
type FallbackOptionChainSet = nasdaq.OptionChainSet & { source: "nasdaq" | "yahoo" };

marketRouter.get("/options/:symbol", async (req, res) => {
  const symbol = req.params.symbol.toUpperCase();
  const expiry = req.query.expiry ? String(req.query.expiry) : undefined;
  try {
    const data = await getOptionChain(symbol, expiry);
    res.json(data);
  } catch (err) {
    fail(req, res, err);
  }
});

// ---- credit-spread candidate scanner (issue eodgooch/OpenTerminal#89, bulk universe scan issue eodgooch/OpenTerminal#90) ----
// Same long cache TTL as /calendar's earningsCalendar() call, for the same
// reason: a public, keyless, best-effort lookup we don't want to hammer.
const EARNINGS_CACHE_TTL = 3_600_000;

export type Candidate = CreditSpreadCandidate & { symbol: string };

/** Resolves one symbol's earnings, in the per-symbol `earnings:${symbol}` cache's shape. */
export type EarningsLookup = (symbol: string) => Promise<tradingview.EarningsInfo[]>;

const earningsCacheKey = (symbol: string) => `earnings:${symbol}`;

/** One TradingView request per uncached symbol -- the single-symbol route's lookup. */
const lookupEarningsOneByOne: EarningsLookup = (symbol) =>
  cached(earningsCacheKey(symbol), EARNINGS_CACHE_TTL, () => tradingview.earningsCalendar([symbol]));

// Symbols per TradingView earnings request in the universe scan (issue eodgooch/OpenTerminal#127).
// earningsCalendar queries each symbol under three exchange prefixes, so a
// chunk of 100 is a 300-ticker scanner request -- the size the issue asked for,
// turning a ~500-ticker universe into 5 requests while keeping each request
// (and what one failed request costs) modest.
const EARNINGS_CHUNK_SIZE = 100;

/**
 * Looks up earnings for every ticker in `tickers` up front, in chunked
 * TradingView requests (issue eodgooch/OpenTerminal#127) instead of one request per ticker, and
 * returns a lookup over the results. Tickers already in the per-symbol
 * earnings cache aren't re-requested; every fetched result is written back to
 * that cache, so later single-symbol lookups are cache hits. A symbol missing
 * from a successful response has no known upcoming earnings (nulls), as in
 * earningsCalendar itself.
 *
 * A failed chunk doesn't fail the scan: its tickers fall back to their
 * last-known (stale) cached value if there is one, and otherwise their lookup
 * rejects -- so scanSymbolForCandidates rejects and scanUniverse skips that
 * ticker, exactly as a failed per-ticker lookup did before batching.
 */
export async function lookupUniverseEarnings(tickers: string[]): Promise<EarningsLookup> {
  const found = new Map<string, tradingview.EarningsInfo[]>();
  const failed = new Map<string, unknown>();
  const uncached: string[] = [];
  for (const symbol of new Set(tickers)) {
    const hit = cacheGet<tradingview.EarningsInfo[]>(earningsCacheKey(symbol));
    if (hit !== undefined) found.set(symbol, hit);
    else uncached.push(symbol);
  }

  for (let i = 0; i < uncached.length; i += EARNINGS_CHUNK_SIZE) {
    const chunk = uncached.slice(i, i + EARNINGS_CHUNK_SIZE);
    try {
      const results = await tradingview.earningsCalendar(chunk);
      const bySymbol = new Map(results.map((r) => [r.symbol, r]));
      for (const symbol of chunk) {
        const info = bySymbol.get(symbol) ?? { symbol, nextEarningsDate: null, lastEarningsDate: null, epsForecast: null };
        cacheStore(earningsCacheKey(symbol), [info], EARNINGS_CACHE_TTL);
        found.set(symbol, [info]);
      }
    } catch (err) {
      console.warn(
        `[market] credit-spread-candidates (bulk): earnings lookup failed for ${chunk.length} tickers (${chunk[0]}..${chunk[chunk.length - 1]})`,
        err instanceof Error ? err.message : err
      );
      for (const symbol of chunk) {
        const stale = staleGet<tradingview.EarningsInfo[]>(earningsCacheKey(symbol));
        if (stale !== undefined) found.set(symbol, stale);
        else failed.set(symbol, err);
      }
    }
  }

  return async (symbol) => {
    const info = found.get(symbol);
    if (info !== undefined) return info;
    if (failed.has(symbol)) throw failed.get(symbol);
    // Not part of the batch: look it up on its own.
    return lookupEarningsOneByOne(symbol);
  };
}

/**
 * Scans one symbol for credit-spread candidates across every qualifying
 * (30-45 DTE) expiration: fetches the front chain + earnings concurrently,
 * selects each qualifying expiration's chain (from the same cached provider
 * response -- one option-chain request per symbol), guards against the
 * yahoo-fallback expiry-mismatch gap, excludes a genuinely-upcoming earnings
 * date, then calls findCreditSpreadCandidates for calls and puts per
 * expiration. Exported (issue eodgooch/OpenTerminal#90) so both the single-ticker route below and
 * the bulk universe-scan route share this one implementation instead of the
 * bulk route re-running it over HTTP per ticker. `lookupEarnings` defaults to
 * a per-symbol cached lookup; the universe scan passes its batched one (see
 * lookupUniverseEarnings). A rejected earnings lookup rejects the whole scan
 * for this symbol rather than scanning without the earnings exclusion.
 * `bulk` (set by the universe scan) keeps the chains on the built-in sources.
 */
export async function scanSymbolForCandidates(
  symbol: string,
  lookupEarnings: EarningsLookup = lookupEarningsOneByOne,
  { bulk = false }: { bulk?: boolean } = {}
): Promise<Candidate[]> {
  const asOf = new Date();
  // frontChain (for expirationDates) and the earnings lookup are independent --
  // fetch them concurrently rather than awaiting frontChain before even starting
  // the earnings request.
  const [frontChain, earnings] = await Promise.all([getOptionChain(symbol, undefined, { bulk }), lookupEarnings(symbol)]);
  const qualifyingDates = frontChain.expirationDates.filter((d) => isWithinDteWindow(d, asOf));

  const chains = await Promise.all(
    qualifyingDates.map(async (date) => {
      // Each dated lookup selects from the same cached per-symbol response the
      // front-month lookup fetched (issue eodgooch/OpenTerminal#126), so none of these re-requests
      // the provider; reusing frontChain outright also skips re-annotating it.
      const chain = date === frontChain.selectedDate ? frontChain : await getOptionChain(symbol, date, { bulk });
      // Guards against the known yahoo-fallback gap where getOptionChain
      // ignores the requested expiry and always returns front-month data
      // (see getOptionChain's yahoo branch) -- looping over several
      // target dates during a nasdaq outage would otherwise get the same
      // (wrong) expiration back every time and silently mislabel it.
      if (chain.selectedDate !== date) {
        console.warn(
          `[market] credit-spread-candidates: ${symbol} requested expiry ${date} but got ${chain.selectedDate}; skipping`
        );
        return null;
      }
      return chain;
    })
  );

  const nowUnixSeconds = Math.floor(asOf.getTime() / 1000);
  const nextEarningsDate = earnings[0]?.nextEarningsDate ?? null;

  return chains
    .filter((c): c is SourcedOptionChain => c !== null)
    .flatMap((chain) => {
      const expiration = chain.selectedDate as string;
      // Exclude the whole expiration when a known, still-upcoming earnings date
      // falls before it. A null, past, or already-elapsed "next earnings date"
      // (e.g. a stale value TradingView hasn't rolled forward yet) never excludes.
      if (nextEarningsDate !== null && nextEarningsDate > nowUnixSeconds) {
        const expiryUnixSeconds = Math.floor(new Date(`${expiration}T00:00:00Z`).getTime() / 1000);
        if (nextEarningsDate < expiryUnixSeconds) return [];
      }
      const calls = findCreditSpreadCandidates(chain.calls, "call", expiration);
      const puts = findCreditSpreadCandidates(chain.puts, "put", expiration);
      return [...calls, ...puts].map((c) => ({ symbol, ...c }));
    });
}

marketRouter.get("/options/:symbol/credit-spread-candidates", async (req, res) => {
  const symbol = req.params.symbol.toUpperCase();
  try {
    const candidates = await scanSymbolForCandidates(symbol);
    res.json(candidates);
  } catch (err) {
    fail(req, res, err);
  }
});

// Worker-pool size for the bulk universe scan below: high enough to get
// through ~500 tickers in reasonable time, low enough not to hammer the
// nasdaq/yahoo providers (each ticker's scan is one option-chain call; its
// earnings come from the scan's up-front batched lookup).
// No concurrency-limiting library is installed; mapWithConcurrency
// (concurrency.ts) is this repo's own small worker-pool helper for exactly
// this kind of fan-out, already used/tested elsewhere.
const UNIVERSE_SCAN_CONCURRENCY = 8;

/**
 * Scans every ticker in `tickers` for credit-spread candidates (via
 * `scanOne`, which defaults to the real scanSymbolForCandidates -- overridable
 * so tests can exercise aggregation/failure-isolation without mocking
 * providers), aggregates the results, and filters out any candidate on a
 * (symbol, expiration) pair in `heldPairs` (see portfolio.ts's
 * heldCreditSpreadPairs). A single ticker's scan failing (delisted, no
 * options chain, provider error, etc.) is expected to happen routinely
 * across 500+ symbols -- caught and skipped here so it can never fail the
 * whole batch. Runs in-process with a bounded worker pool (see
 * UNIVERSE_SCAN_CONCURRENCY) rather than 500+ HTTP self-requests. Earnings
 * for the whole universe are looked up first, in chunks (issue eodgooch/OpenTerminal#127), and
 * handed to each `scanOne` call.
 */
export async function scanUniverse(
  tickers: string[],
  heldPairs: ReadonlySet<string>,
  // A bulk scan: never asks a plugin's Market Data Source (ADR-0011).
  scanOne: (symbol: string, lookupEarnings: EarningsLookup) => Promise<Candidate[]> = (symbol, lookupEarnings) =>
    scanSymbolForCandidates(symbol, lookupEarnings, { bulk: true }),
  concurrency = UNIVERSE_SCAN_CONCURRENCY
): Promise<Candidate[]> {
  const lookupEarnings = await lookupUniverseEarnings(tickers);
  const perTicker = await mapWithConcurrency(tickers, concurrency, async (symbol) => {
    try {
      return await scanOne(symbol, lookupEarnings);
    } catch (err) {
      console.warn(
        `[market] credit-spread-candidates (bulk): ${symbol} failed, skipping`,
        err instanceof Error ? err.message : err
      );
      return [];
    }
  });
  const all = perTicker.flat();
  return excludeHeldPositions(all, heldPairs).sort((a, b) => b.creditToWidthRatio - a.creditToWidthRatio);
}

// Bulk/universe version of the credit-spread scanner above (issue eodgooch/OpenTerminal#90): scans
// every ticker in the manually-maintained S&P 500 + Nasdaq 100 universe file
// (server/src/data/sp500-nasdaq100.json) instead of one symbol. Touches
// portfolio/DB data (heldCreditSpreadPairs) so, unlike the rest of this
// keyless marketRouter, it requires the API key -- applied per-route here
// rather than on the whole router, which stays keyless for every other route.
marketRouter.get("/credit-spread-candidates", requireApiKey, async (req, res) => {
  try {
    const heldPairs = heldCreditSpreadPairs(currentUser(req).id);
    const candidates = await scanUniverse(universe.tickers, heldPairs);
    res.json(candidates);
  } catch (err) {
    fail(req, res, err);
  }
});

// Read-only companion to the live bulk-scan route above (issue eodgooch/OpenTerminal#91): instead
// of re-running the ~500-ticker scan on every request, this reads whatever
// the daily scheduled scan (server/src/scheduler.ts) last wrote into the
// shared cache entry (see universeScanCache.ts). A cheap local cache read
// rather than a provider-hitting operation, so unlike the route above it
// stays keyless, matching the rest of this router. Before the first
// scheduled run has ever completed (e.g. right after a fresh server start),
// readLatestUniverseScan() returns an empty "no scan yet" shape rather than
// throwing or 404ing.
marketRouter.get("/credit-spread-candidates/latest", (_req, res) => {
  res.json(readLatestUniverseScan());
});

// ---- crypto ----

marketRouter.get("/crypto", async (req, res) => {
  try {
    const data = await cached("crypto:markets", 5_000, () =>
      withFallback([
        ["coingecko", () => coingecko.markets(50)],
        ["binance", () => binance.markets()],
        ["kraken", () => kraken.markets()],
      ])
    );
    res.json(data);
  } catch (err) {
    fail(req, res, err);
  }
});

marketRouter.get("/crypto/global", async (req, res) => {
  try {
    const data = await cached("crypto:global", 120_000, () =>
      withFallback([["coingecko", () => coingecko.globalStats()]])
    );
    res.json(data);
  } catch (err) {
    fail(req, res, err);
  }
});

marketRouter.get("/crypto/orderbook/:symbol", async (req, res) => {
  const symbol = req.params.symbol.toUpperCase();
  if (!binance.CRYPTO_SYMBOLS.has(symbol)) {
    return res.status(400).json({ error: "unsupported crypto symbol" });
  }
  try {
    const data = await cached(`orderbook:${symbol}`, 5_000, () =>
      withFallback([["binance", () => binance.orderBook(symbol)]])
    );
    res.json(data);
  } catch (err) {
    fail(req, res, err);
  }
});

// ---- macro: treasury yield curve (FRED) + key indexes via ETF proxies (Nasdaq) ----

const YIELD_SERIES: Array<{ id: string; tenor: string }> = [
  { id: "DGS3MO", tenor: "3M" },
  { id: "DGS5", tenor: "5Y" },
  { id: "DGS10", tenor: "10Y" },
  { id: "DGS30", tenor: "30Y" },
];

const INDEX_PROXIES: Record<string, string> = {
  SPY: "S&P 500 (SPY)",
  DIA: "Dow Jones (DIA)",
  QQQ: "Nasdaq 100 (QQQ)",
  IWM: "Russell 2000 (IWM)",
  GLD: "Gold (GLD)",
  USO: "WTI Crude (USO)",
  TLT: "20Y+ Treasury (TLT)",
  UUP: "Dollar Index (UUP)",
};

// ---- EU macro: ECB AAA euro-area yield curve + policy rate + HICP inflation,
// plus key European indexes via US-listed ETF proxies (same trick as the US
// index proxies above — Nasdaq/Yahoo already carry these tickers, so no new
// quote provider is needed).

const EU_YIELD_SERIES: Array<{ flowRef: string; key: string; tenor: string }> = [
  { flowRef: "YC", key: "B.U2.EUR.4F.G_N_A.SV_C_YM.SR_3M", tenor: "3M" },
  { flowRef: "YC", key: "B.U2.EUR.4F.G_N_A.SV_C_YM.SR_5Y", tenor: "5Y" },
  { flowRef: "YC", key: "B.U2.EUR.4F.G_N_A.SV_C_YM.SR_10Y", tenor: "10Y" },
  { flowRef: "YC", key: "B.U2.EUR.4F.G_N_A.SV_C_YM.SR_30Y", tenor: "30Y" },
];

// Deposit facility rate — the ECB's operative policy rate since the 2024
// operational framework review (not the main refinancing rate).
const EU_POLICY_RATE = { flowRef: "FM", key: "D.U2.EUR.4F.KR.DFR.LEV" };
const EU_INFLATION = { flowRef: "ICP", key: "M.U2.N.000000.4.ANR" }; // HICP, y/y

const EU_INDEX_PROXIES: Record<string, string> = {
  FEZ: "Euro Stoxx 50 (FEZ)",
  IEUR: "MSCI Europe (IEUR)",
  EWG: "Germany (EWG)",
  EWU: "UK (EWU)",
  EWQ: "France (EWQ)",
  EWI: "Italy (EWI)",
};

marketRouter.get("/macro", async (req, res) => {
  try {
    if (req.query.region === "eu") {
      const [yieldResults, policyRate, inflation, quotes] = await Promise.all([
        Promise.allSettled(
          EU_YIELD_SERIES.map((s) => cached(`ecb:${s.key}`, 300_000, () => ecb.latest(s.flowRef, s.key)))
        ),
        cached(`ecb:${EU_POLICY_RATE.key}`, 300_000, () => ecb.latest(EU_POLICY_RATE.flowRef, EU_POLICY_RATE.key)).catch(
          () => null
        ),
        cached(`ecb:${EU_INFLATION.key}`, 300_000, () => ecb.latest(EU_INFLATION.flowRef, EU_INFLATION.key)).catch(
          () => null
        ),
        getQuotes(Object.keys(EU_INDEX_PROXIES)),
      ]);
      const yields = EU_YIELD_SERIES.map((s, i) => {
        const r = yieldResults[i];
        return { tenor: s.tenor, value: r.status === "fulfilled" ? r.value?.value ?? null : null };
      }).filter((y) => y.value !== null);

      const indexes = quotes.map((q) => ({
        symbol: q.symbol,
        label: EU_INDEX_PROXIES[q.symbol] ?? q.symbol,
        price: q.price,
        changePercent: q.changePercent,
      }));

      if (yields.length === 0 && indexes.length === 0) throw new Error("no EU macro data from any provider");
      res.json({
        yields,
        vix: null,
        indexes,
        policyRate: policyRate?.value ?? null,
        inflation: inflation?.value ?? null,
      });
      return;
    }

    const [yieldResults, vix, quotes] = await Promise.all([
      Promise.allSettled(YIELD_SERIES.map((s) => cached(`fred:${s.id}`, 300_000, () => fred.latest(s.id)))),
      cached("fred:VIXCLS", 300_000, () => fred.latest("VIXCLS")).catch(() => null),
      getQuotes(Object.keys(INDEX_PROXIES)),
    ]);
    const yields = YIELD_SERIES.map((s, i) => {
      const r = yieldResults[i];
      return { tenor: s.tenor, value: r.status === "fulfilled" ? r.value?.value ?? null : null };
    }).filter((y) => y.value !== null);

    const indexes = quotes.map((q) => ({
      symbol: q.symbol,
      label: INDEX_PROXIES[q.symbol] ?? q.symbol,
      price: q.price,
      changePercent: q.changePercent,
    }));

    if (yields.length === 0 && indexes.length === 0) throw new Error("no macro data from any provider");
    res.json({ yields, vix: vix?.value ?? null, indexes, policyRate: null, inflation: null });
  } catch (err) {
    fail(req, res, err);
  }
});

// ---- heatmap + screener over the full market (TradingView scanner — live) ----
// ?market=eu switches from the whole-US scan to the merged major-European-
// exchanges scan (see tradingview.europeMarketScan).

function marketParam(req: any): "us" | "eu" {
  return req.query.market === "eu" ? "eu" : "us";
}

// TradingView reports market cap in each stock's own listing currency (SEK,
// GBP, CHF, ...), not EUR — left unconverted, a 1.2T SEK Swedish company would
// outrank a 550B EUR Dutch one in the merged EU scan. Reference rates come
// from the same ECB source as the EU macro widget, so this needs no new
// provider (rate = local-currency units per 1 EUR).
const EU_FX_SERIES: Record<string, { flowRef: string; key: string }> = {
  GBP: { flowRef: "EXR", key: "D.GBP.EUR.SP00.A" },
  SEK: { flowRef: "EXR", key: "D.SEK.EUR.SP00.A" },
  CHF: { flowRef: "EXR", key: "D.CHF.EUR.SP00.A" },
};

async function eurFxRates(): Promise<Record<string, number>> {
  const rates: Record<string, number> = { EUR: 1 };
  const entries = await Promise.all(
    Object.entries(EU_FX_SERIES).map(async ([ccy, s]) => {
      const point = await cached(`ecb:fx:${ccy}`, 3_600_000, () => ecb.latest(s.flowRef, s.key)).catch(() => null);
      return [ccy, point?.value ?? null] as const;
    })
  );
  for (const [ccy, rate] of entries) if (rate) rates[ccy] = rate;
  return rates;
}

async function marketRows(market: "us" | "eu"): Promise<tradingview.MarketRow[]> {
  if (market === "eu") {
    return cached("marketscan:eu", 5_000, async () => {
      const [rows, fx] = await Promise.all([tradingview.europeMarketScan(1500), eurFxRates()]);
      return rows.map((r) => {
        const rate = r.currency ? fx[r.currency] : undefined;
        return rate && r.marketCap ? { ...r, marketCap: r.marketCap / rate } : r;
      });
    });
  }
  return cached("marketscan:full", 3_000, () => tradingview.marketScan(1500));
}

marketRouter.get("/heatmap", async (req, res) => {
  try {
    const rows = await marketRows(marketParam(req));
    const top = rows.filter((r) => r.marketCap).slice(0, 150);
    res.json(top);
  } catch (err) {
    fail(req, res, err);
  }
});

marketRouter.get("/screener", async (req, res) => {
  try {
    let rows = await marketRows(marketParam(req));
    const num = (v: unknown) => (v === undefined ? undefined : Number(v));
    const f = {
      sector: req.query.sector ? String(req.query.sector) : undefined,
      marketCapMin: num(req.query.marketCapMin),
      changeMin: num(req.query.changeMin),
      changeMax: num(req.query.changeMax),
      volumeMin: num(req.query.volumeMin),
    };
    rows = rows.filter((r) => {
      if (f.sector && r.sector !== f.sector) return false;
      if (f.marketCapMin !== undefined && (r.marketCap ?? 0) < f.marketCapMin) return false;
      if (f.changeMin !== undefined && (r.changePercent ?? -Infinity) < f.changeMin) return false;
      if (f.changeMax !== undefined && (r.changePercent ?? Infinity) > f.changeMax) return false;
      if (f.volumeMin !== undefined && (r.volume ?? 0) < f.volumeMin) return false;
      return true;
    });
    const sortKey = String(req.query.sort ?? "marketCap") as keyof tradingview.MarketRow;
    const dir = req.query.dir === "asc" ? 1 : -1;
    rows = [...rows].sort((a, b) => {
      const av = (a[sortKey] as number | null) ?? -Infinity;
      const bv = (b[sortKey] as number | null) ?? -Infinity;
      return (av < bv ? -1 : av > bv ? 1 : 0) * dir;
    });
    res.json(rows.slice(0, 500));
  } catch (err) {
    fail(req, res, err);
  }
});

marketRouter.get("/sectors", async (req, res) => {
  try {
    const rows = await marketRows(marketParam(req));
    res.json([...new Set(rows.map((r) => r.sector))].sort());
  } catch (err) {
    res.json([]);
  }
});

// ---- market recap: templated end-of-day-style narrative + supporting stats ----

const RECAP_TTL = 15_000;

function pct(n: number | null | undefined): string {
  if (n === null || n === undefined) return "flat";
  return `${n >= 0 ? "+" : ""}${n.toFixed(2)}%`;
}

function buildRecapSummary(d: {
  indexes: Array<{ symbol: string; label: string; changePercent: number | null }>;
  bestSector?: { sector: string; avgChangePercent: number };
  worstSector?: { sector: string; avgChangePercent: number };
  gainers: tradingview.MarketRow[];
  losers: tradingview.MarketRow[];
  vix: number | null;
}): string {
  const spy = d.indexes.find((i) => i.symbol === "SPY");
  const qqq = d.indexes.find((i) => i.symbol === "QQQ");
  const dia = d.indexes.find((i) => i.symbol === "DIA");
  const spyChange = spy?.changePercent ?? 0;
  const dir = spyChange > 0.15 ? "trading higher" : spyChange < -0.15 ? "trading lower" : "little changed";

  const parts: string[] = [];
  parts.push(
    `US stocks are ${dir}, with the S&P 500 ${pct(spy?.changePercent)}, the Nasdaq 100 ${pct(qqq?.changePercent)} and the Dow ${pct(dia?.changePercent)}.`
  );
  if (d.bestSector && d.worstSector && d.bestSector.sector !== d.worstSector.sector) {
    parts.push(
      `${d.bestSector.sector} is leading sector performance (${pct(d.bestSector.avgChangePercent)}), while ${d.worstSector.sector} lags (${pct(d.worstSector.avgChangePercent)}).`
    );
  }
  if (d.gainers[0] && d.losers[0]) {
    parts.push(
      `${d.gainers[0].name} paces advancers, up ${pct(d.gainers[0].changePercent)}, while ${d.losers[0].name} is the biggest decliner, down ${pct(
        d.losers[0].changePercent
      )}.`
    );
  }
  if (d.vix !== null) {
    parts.push(`The VIX volatility index is at ${d.vix.toFixed(2)}.`);
  }
  return parts.join(" ");
}

marketRouter.get("/recap", async (req, res) => {
  try {
    const data = await cached("recap:full", RECAP_TTL, async () => {
      const [quotes, vix, rows, headlines] = await Promise.all([
        getQuotes(Object.keys(INDEX_PROXIES)),
        cached("fred:VIXCLS", 300_000, () => fred.latest("VIXCLS")).catch(() => null),
        marketRows("us"),
        cached("news:recap", NEWS_TTL, async () => {
          const sources = news.NEWS_SOURCES.filter((s) => s.scope === "global");
          const lists = await Promise.allSettled(sources.map((s) => s.fetch()));
          const ok = lists.filter((r) => r.status === "fulfilled").map((r) => (r as any).value);
          if (ok.length === 0) throw new Error("all news sources failed");
          return news.dedupe(ok);
        }),
      ]);

      const indexes = quotes.map((q) => ({
        symbol: q.symbol,
        label: INDEX_PROXIES[q.symbol] ?? q.symbol,
        price: q.price,
        changePercent: q.changePercent,
      }));

      const ranked = rows.filter((r) => (r.marketCap ?? 0) > 2_000_000_000 && r.changePercent !== null);
      const gainers = [...ranked].sort((a, b) => (b.changePercent ?? 0) - (a.changePercent ?? 0)).slice(0, 5);
      const losers = [...ranked].sort((a, b) => (a.changePercent ?? 0) - (b.changePercent ?? 0)).slice(0, 5);

      const sectorMap = new Map<string, { sum: number; count: number }>();
      for (const r of rows) {
        if (r.changePercent === null || !r.sector) continue;
        const cur = sectorMap.get(r.sector) ?? { sum: 0, count: 0 };
        cur.sum += r.changePercent;
        cur.count += 1;
        sectorMap.set(r.sector, cur);
      }
      const sectors = [...sectorMap.entries()]
        .map(([sector, { sum, count }]) => ({ sector, avgChangePercent: sum / count }))
        .sort((a, b) => b.avgChangePercent - a.avgChangePercent);

      const bestSector = sectors[0];
      const worstSector = sectors[sectors.length - 1];

      const summary = buildRecapSummary({ indexes, bestSector, worstSector, gainers, losers, vix: vix?.value ?? null });

      return {
        summary,
        updatedAt: new Date().toISOString(),
        indexes,
        vix: vix?.value ?? null,
        gainers,
        losers,
        sectors: sectors.slice(0, 3).concat(sectors.length > 3 ? sectors.slice(-3) : []),
        news: headlines.slice(0, 6),
      };
    });
    res.json(data);
  } catch (err) {
    fail(req, res, err);
  }
});

// ---- earnings calendar for a list of symbols ----

marketRouter.get("/calendar", async (req, res) => {
  const symbols = String(req.query.symbols ?? "")
    .split(",")
    .map((s) => s.trim().toUpperCase())
    .filter(Boolean)
    .slice(0, 30);
  if (symbols.length === 0) return res.status(400).json({ error: "symbols required" });
  try {
    const data = await cached(`calendar:${symbols.join(",")}`, 3_600_000, () => tradingview.earningsCalendar(symbols));
    res.json(data);
  } catch (err) {
    fail(req, res, err);
  }
});

// ---- earnings history: forecast vs actual per quarter, plus next-day price move ----

// How far before a report date the "day after earnings" move looks for its
// first close (see earningsHistory).
const EARNINGS_LOOKBACK_SECONDS = 3 * 86_400;

/**
 * Forecast vs actual per reported quarter, each with the next-day price move.
 * The daily bars come from the price-history service as a date range reaching
 * back to the oldest quarter (issue eodgooch/OpenTerminal#163), so they are read from the stored
 * daily series the charts share: with the series stored and fresh this makes
 * no price fetch, and with nothing stored it fills the store for the charts.
 * A date range rather than the 1Y window, because the oldest quarter Nasdaq
 * lists can fall just before the 1Y window starts.
 */
export async function earningsHistory(
  symbol: string,
  service: Pick<PriceHistoryService, "getDailyHistory"> = priceHistory
) {
  const surprises = await nasdaq.earningsSurprise(symbol);
  if (surprises.length === 0) return [];
  const oldest = Math.min(...surprises.map((s) => s.dateReported));
  const candles = await service.getDailyHistory(symbol, oldest - EARNINGS_LOOKBACK_SECONDS);
  const sorted = [...candles].sort((a, b) => a.time - b.time);
  // Nearest trading-day close on/after a given date, and the close of the
  // trading day right after that — the "day after earnings" move.
  const closeOnOrAfter = (unixSeconds: number) => {
    for (let i = 0; i < sorted.length; i++) {
      if (sorted[i].time >= unixSeconds - EARNINGS_LOOKBACK_SECONDS) return i;
    }
    return -1;
  };
  return surprises.map((s) => {
    const idx = closeOnOrAfter(s.dateReported);
    const dayAfterChangePercent =
      idx >= 0 && idx + 1 < sorted.length
        ? ((sorted[idx + 1].close - sorted[idx].close) / sorted[idx].close) * 100
        : null;
    return { ...s, dayAfterChangePercent };
  });
}

marketRouter.get("/earnings-history/:symbol", async (req, res) => {
  const symbol = req.params.symbol.toUpperCase();
  try {
    // Kept for Nasdaq's earnings-surprise call, which changes once a quarter;
    // the price bars behind it are the shared store's.
    const data = await cached(`earnings-history:${symbol}`, 3_600_000, () => earningsHistory(symbol));
    res.json(data);
  } catch (err) {
    fail(req, res, err);
  }
});

// ---- short sale volume (FINRA Reg SHO daily file) ----

marketRouter.get("/short-volume/:symbol", async (req, res) => {
  const symbol = req.params.symbol.toUpperCase();
  try {
    const day = await cached("finra-shortvol-day", 6 * 3_600_000, () => finra.latestDay());
    const row = day.get(symbol);
    if (!row) return res.json(null);
    res.json({ ...row, shortVolumePercent: (row.shortVolume / row.totalVolume) * 100 });
  } catch (err) {
    fail(req, res, err);
  }
});

// ---- insider transactions (SEC EDGAR Form 4) ----

marketRouter.get("/insider/:symbol", async (req, res) => {
  const symbol = req.params.symbol.toUpperCase();
  try {
    const data = await cached(`insider:${symbol}`, 3_600_000, () => secedgar.insiderTransactions(symbol));
    res.json(data);
  } catch (err) {
    fail(req, res, err);
  }
});

// ---- congress trades: global feed (issue eodgooch/OpenTerminal#113) ----
//
// Reads straight from the congress_trades table (see db.ts) that
// congressTradesIngest.ts (eodgooch/OpenTerminal#111) populates -- no provider/cache layer, same
// direct-db-read pattern as routes/portfolio.ts's GET "/" rather than this
// file's usual provider-fallback + cache shape. This is the *global* feed
// only (every member, every chamber); a symbol-scoped mode is a separate
// ticket (eodgooch/OpenTerminal#114) and isn't built here.
//
// Date-range filter applies to disclosure_date, not transaction_date: every
// row has a non-null disclosure_date (it's NOT NULL in the schema), while
// transaction_date is null for an unparseable House paper filing (see db.ts's
// comment on congress_trades) -- filtering on disclosure_date means a date
// range never silently drops those rows. disclosure_date is also what the
// STOCK Act's 45-day lag note (surfaced in the widget) is actually about: a
// caller asking "what was disclosed this week" wants disclosure_date, not
// whenever the underlying trade happened.
export type CongressTradesFilter = {
  chamber: "house" | "senate" | null;
  transactionType: "buy" | "sell" | null;
  from: string | null;
  to: string | null;
  // Issue eodgooch/OpenTerminal#114's symbol-scoped mode: uppercased to match the casing
  // houseClerk.ts/senateefd.ts actually store ticker in (house's
  // TICKER_SHAPE_RE requires uppercase; the Senate eFD site's Ticker column
  // is rendered uppercase and senateefd.ts's extractTicker passes it through
  // verbatim) -- normalizing here means a lowercase/mixed-case symbol from
  // the client (e.g. useWidgetSymbol's active symbol) still matches.
  ticker: string | null;
};

const ISO_DATE_RE = /^\d{4}-\d{2}-\d{2}$/;

/** Narrows arbitrary (and possibly malformed/malicious) query-string values
 * down to a safe filter shape -- an unrecognized or malformed value for a
 * given filter is treated the same as that filter being absent, rather than
 * erroring, so a typo'd filter degrades to "unfiltered" instead of 400ing. */
export function parseCongressTradesFilter(query: Record<string, unknown>): CongressTradesFilter {
  const chamberRaw = typeof query.chamber === "string" ? query.chamber.toLowerCase() : null;
  const chamber = chamberRaw === "house" || chamberRaw === "senate" ? chamberRaw : null;

  const typeRaw = typeof query.type === "string" ? query.type.toLowerCase() : null;
  const transactionType = typeRaw === "buy" || typeRaw === "sell" ? typeRaw : null;

  const fromRaw = typeof query.from === "string" ? query.from : null;
  const from = fromRaw && ISO_DATE_RE.test(fromRaw) ? fromRaw : null;

  const toRaw = typeof query.to === "string" ? query.to : null;
  const to = toRaw && ISO_DATE_RE.test(toRaw) ? toRaw : null;

  const tickerRaw = typeof query.ticker === "string" ? query.ticker.trim().toUpperCase() : null;
  const ticker = tickerRaw ? tickerRaw : null;

  return { chamber, transactionType, from, to, ticker };
}

/** Builds a parameterized SQL query from an already-validated filter --
 * every value lands as a bound `?` parameter, never string-interpolated, so
 * this is safe even though the filter ultimately comes from user input. */
export function buildCongressTradesQuery(filter: CongressTradesFilter): { sql: string; params: unknown[] } {
  const clauses: string[] = [];
  const params: unknown[] = [];

  if (filter.chamber) {
    clauses.push("chamber = ?");
    params.push(filter.chamber);
  }
  if (filter.transactionType) {
    clauses.push("transaction_type = ?");
    params.push(filter.transactionType);
  }
  if (filter.from) {
    clauses.push("disclosure_date >= ?");
    params.push(filter.from);
  }
  if (filter.to) {
    clauses.push("disclosure_date <= ?");
    params.push(filter.to);
  }
  if (filter.ticker) {
    // A null `ticker` column (unresolved/non-equity row) never equals a
    // non-null bound parameter in SQL, so this clause naturally excludes
    // those rows from symbol mode -- see issue eodgooch/OpenTerminal#114's acceptance criteria
    // and this file's "treats a mixed batch..." route test below.
    clauses.push("ticker = ?");
    params.push(filter.ticker);
  }

  const where = clauses.length > 0 ? ` WHERE ${clauses.join(" AND ")}` : "";
  // Newest-disclosed-first by default; `id DESC` as a stable tiebreak for
  // rows sharing a disclosure_date (common -- many PTR lines land on the
  // same filing date). The client sorts by amount client-side (issue eodgooch/OpenTerminal#113's
  // "sortable by the range's lower bound" requirement) rather than this
  // route taking a `sort` param, since the full filtered set is small enough
  // to ship in one response and re-sort in the widget.
  const sql = `SELECT * FROM congress_trades${where} ORDER BY disclosure_date DESC, id DESC LIMIT 1000`;
  return { sql, params };
}

export type CongressTradeRow = {
  id: number;
  chamber: "house" | "senate";
  member_name: string;
  owner_type: "self" | "spouse" | "dependent-child";
  ticker: string | null;
  asset_description: string;
  transaction_type: "buy" | "sell" | "exchange" | null;
  transaction_date: string | null;
  disclosure_date: string;
  amount_range_low: number | null;
  amount_range_high: number | null;
  amount_range_label: string;
  source_url: string;
  parseable: number;
};

export function toCongressTradeDto(row: CongressTradeRow) {
  return {
    id: row.id,
    chamber: row.chamber,
    memberName: row.member_name,
    ownerType: row.owner_type,
    ticker: row.ticker,
    assetDescription: row.asset_description,
    transactionType: row.transaction_type,
    transactionDate: row.transaction_date,
    disclosureDate: row.disclosure_date,
    amountRangeLow: row.amount_range_low,
    amountRangeHigh: row.amount_range_high,
    amountRangeLabel: row.amount_range_label,
    sourceUrl: row.source_url,
    parseable: row.parseable === 1,
  };
}

marketRouter.get("/congress-trades", (req, res) => {
  try {
    const filter = parseCongressTradesFilter(req.query as Record<string, unknown>);
    const { sql, params } = buildCongressTradesQuery(filter);
    const rows = db.prepare(sql).all(...params) as CongressTradeRow[];
    res.json(rows.map(toCongressTradeDto));
  } catch (err) {
    fail(req, res, err);
  }
});
