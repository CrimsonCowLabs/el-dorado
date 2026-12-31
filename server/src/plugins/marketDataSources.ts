// The Market Data Source registry (Plugin API 1.2.0, ADR-0011, eodgooch/OpenTerminal#193). A plugin's server entry
// registers one source naming the data kinds it serves; while the plugin is switched on, the
// core asks it first for those kinds and the built-in sources are the fallback. A Price Bar
// source may declare the Market Sessions its bars cover (Plugin API 1.3.0, eodgooch/OpenTerminal#215).
//
// Quotes (eodgooch/OpenTerminal#193), Price Bars and option chains (eodgooch/OpenTerminal#194) are routed. A later kind adds a key to
// MARKET_DATA_KINDS, an optional function to MarketDataSource and a `<kind>Sources()` here;
// nothing a plugin already does changes. Sources are kept in registration order, which is the
// `plugins` config order. The order the user sets on the Plugins page (eodgooch/OpenTerminal#195), a stored
// Setting per kind, is read on every call and puts the sources it names first, in its order.
import {
  MARKET_DATA_BAR_SESSIONS,
  MARKET_DATA_KINDS,
  type MarketDataKind,
  type MarketDataBarSessions,
  type MarketDataBarsRequest,
  type MarketDataOptionChainRequest,
  type MarketDataOptionContract,
  type MarketDataQuote,
  type MarketDataSource,
} from "@crimsoncowlabs/el-dorado-plugin-api";
import { cacheGet, cacheSet } from "../cache.js";
import { getMarketDataSourceOrder } from "../config.js";
import { tracked } from "../providers/registry.js";
import type { NasdaqChain, NasdaqOptionRow } from "../providers/nasdaq.js";
import type { Candle, Quote } from "../providers/yahoo.js";

type QuoteFetcher = NonNullable<MarketDataSource["quotes"]>;
type PriceBarFetcher = NonNullable<MarketDataSource["priceBars"]>;
type OptionChainFetcher = MarketDataSource["optionChains"];

/** A plugin's source as the loader hands it over. */
export interface RegisteredMarketDataSource {
  /** The plugin's manifest id. */
  pluginId: string;
  /** Whether its plugin is switched on right now, asked on every request. */
  enabled: () => boolean;
  source: MarketDataSource;
}

/** A switched-on source that serves quotes. */
export interface QuoteSource {
  /** Its name in the provider health stats and in its quotes' `source`: `plugin:<id>`. */
  name: string;
  quotes: QuoteFetcher;
}

/** A switched-on source that serves Price Bars. */
export interface PriceBarSource {
  /** Its name in the provider health stats: `plugin:<id>`. */
  name: string;
  priceBars: PriceBarFetcher;
  /** The Market Sessions it declared its bars cover (Plugin API 1.3.0, eodgooch/OpenTerminal#215); left out, `core`. */
  sessions?: MarketDataBarSessions;
}

/** A switched-on source that serves option chains. */
export interface OptionChainSource {
  /** Its name in the provider health stats and in its cached chains' keys: `plugin:<id>`. */
  name: string;
  optionChains: OptionChainFetcher;
}

/** One kind's sources as the Plugins page lists them (eodgooch/OpenTerminal#195). */
export interface MarketDataKindSources {
  /** `stored` when the user saved an order for the kind, else `default` (the plugins config order). */
  order: "stored" | "default";
  /** Every registered source that serves the kind, switched on or off, first choice first. */
  sources: Array<{ pluginId: string; enabled: boolean }>;
}

export interface MarketDataSourceRegistry {
  register(entry: RegisteredMarketDataSource): void;
  /** Every registered source of one kind, switched on or off, in the order they're asked. */
  sources(kind: MarketDataKind): MarketDataKindSources;
  /** Every switched-on plugin's quote source, first choice first. */
  quoteSources(): QuoteSource[];
  /** Every switched-on plugin's Price Bar source, first choice first. */
  priceBarSources(): PriceBarSource[];
  /** Every switched-on plugin's option chain source, first choice first. */
  optionChainSources(): OptionChainSource[];
  /**
   * Whether a quote, cached or fresh, came from a plugin's source that is switched off now
   * (its `source` is `plugin:<id>` and that plugin isn't on), so it must not be served.
   */
  isFromSwitchedOffSource(quote: { source: string }): boolean;
}

/** A plugin's source's name in the provider health stats and in its quotes' `source`. */
export function marketDataSourceName(pluginId: string): string {
  return `plugin:${pluginId}`;
}

/**
 * Puts the entries the stored order names first, in its order, then the rest in registration
 * (plugins config) order. An id that no registered entry has, such as a Plugin since removed
 * from the plugins config, is skipped.
 */
function ordered<T extends { pluginId: string }>(entries: readonly T[], storedOrder: readonly string[] | undefined): T[] {
  if (!storedOrder) return [...entries];
  const rank = new Map<string, number>();
  storedOrder.forEach((id, i) => {
    if (!rank.has(id)) rank.set(id, i);
  });
  const last = storedOrder.length;
  return entries
    .map((entry, i) => ({ entry, i, r: rank.get(entry.pluginId) ?? last }))
    .sort((x, y) => x.r - y.r || x.i - y.i)
    .map(({ entry }) => entry);
}

export function createMarketDataSourceRegistry(): MarketDataSourceRegistry {
  const entries: RegisteredMarketDataSource[] = [];
  /** The entries serving one kind, switched on or off, first choice first by its stored order. */
  const serving = (kind: MarketDataKind, storedOrder: readonly string[] | undefined) =>
    ordered(
      entries.filter((e) => e.source[kind] !== undefined),
      storedOrder
    );
  return {
    register(entry) {
      entries.push(entry);
    },
    sources(kind) {
      const storedOrder = getMarketDataSourceOrder(kind);
      return {
        order: storedOrder ? "stored" : "default",
        sources: serving(kind, storedOrder).map(({ pluginId, enabled }) => ({ pluginId, enabled: enabled() })),
      };
    },
    quoteSources() {
      return serving("quotes", getMarketDataSourceOrder("quotes")).flatMap(({ pluginId, enabled, source }) =>
        source.quotes && enabled() ? [{ name: marketDataSourceName(pluginId), quotes: source.quotes }] : []
      );
    },
    priceBarSources() {
      return serving("priceBars", getMarketDataSourceOrder("priceBars")).flatMap(({ pluginId, enabled, source }) =>
        source.priceBars && enabled()
          ? [
              {
                name: marketDataSourceName(pluginId),
                priceBars: source.priceBars,
                sessions: source.priceBarSessions ?? "core",
              },
            ]
          : []
      );
    },
    optionChainSources() {
      return serving("optionChains", getMarketDataSourceOrder("optionChains")).flatMap(({ pluginId, enabled, source }) =>
        enabled() ? [{ name: marketDataSourceName(pluginId), optionChains: source.optionChains }] : []
      );
    },
    isFromSwitchedOffSource(quote) {
      const entry = entries.find((e) => marketDataSourceName(e.pluginId) === quote.source);
      return entry !== undefined && !entry.enabled();
    },
  };
}

/** The server's one registry, filled by the plugin loader at start-up. */
export const marketDataSourceRegistry = createMarketDataSourceRegistry();

/**
 * Checks what a plugin passed to registerMarketDataSource and returns it as a MarketDataSource.
 * Throws, naming the problem, for anything else: the loader turns that into the plugin's one
 * skip line, like any other load error.
 */
export function validateMarketDataSource(source: unknown): MarketDataSource {
  if (typeof source !== "object" || source === null || Array.isArray(source)) {
    throw new Error("a Market Data Source must be an object with one function per data kind it serves");
  }
  const fields = source as Record<string, unknown>;
  const routed = MARKET_DATA_KINDS.join(", ");
  // A function under any other own key names a kind the core doesn't route. Other own fields
  // (a class's state, a kind left undefined) are just ignored.
  for (const key of Object.keys(source)) {
    if (!(MARKET_DATA_KINDS as readonly string[]).includes(key) && typeof fields[key] === "function") {
      throw new Error(`its Market Data Source names "${key}", a kind this build of El Dorado doesn't route (it routes: ${routed})`);
    }
  }
  // Routed kinds are read with `[]`, so a class instance's methods count too.
  const kinds = MARKET_DATA_KINDS.filter((kind) => fields[kind] !== undefined);
  // Plugin API 2.12.0 (#189, ADR-0029): every source has option chains, with no back-compat.
  if (fields.optionChains === undefined) {
    throw new Error(`its Market Data Source has no "optionChains", which every source must have: one that serves no chains answers null`);
  }
  for (const kind of kinds) {
    if (typeof fields[kind] !== "function") throw new Error(`its Market Data Source's "${kind}" must be a function`);
  }
  // Plugin API 1.3.0 (eodgooch/OpenTerminal#215): the Market Sessions its Price Bars cover, `core` when left out.
  const sessions = fields.priceBarSessions;
  if (sessions !== undefined && !(MARKET_DATA_BAR_SESSIONS as readonly unknown[]).includes(sessions)) {
    throw new Error(`its Market Data Source's "priceBarSessions" must be "core" or "all"`);
  }
  // A copy with each function bound to the plugin's object, so a kind added to that object
  // later never reaches the core unchecked, and a class's methods keep their `this`.
  return {
    ...Object.fromEntries(kinds.map((kind) => [kind, (fields[kind] as (...args: unknown[]) => unknown).bind(source)])),
    ...(sessions === undefined ? {} : { priceBarSessions: sessions }),
  } as MarketDataSource;
}

/** How long the core waits for one source's quotes before asking the next source instead. */
export const QUOTE_SOURCE_TIMEOUT_MS = 5_000;

/** Rejects after `ms`. The plugin's call isn't cancelled (the contract has no way to); its
 * late answer is just ignored. */
function withTimeout<T>(promise: Promise<T>, ms: number): Promise<T> {
  let timer: NodeJS.Timeout | undefined;
  const timeout = new Promise<never>((_, reject) => {
    timer = setTimeout(() => reject(new Error(`timed out after ${ms}ms`)), ms);
  });
  return Promise.race([promise, timeout]).finally(() => clearTimeout(timer));
}

/** A numeric field of a plugin's quote as the core's Quote has it: a finite number, else null. */
function num(value: unknown): number | null {
  return typeof value === "number" && Number.isFinite(value) ? value : null;
}

function str(value: unknown): string | null {
  return typeof value === "string" ? value : null;
}

/** A plugin's quote as the core's Quote, or null when it isn't usable (no finite price). */
function toQuote(raw: MarketDataQuote, source: string): Quote | null {
  const price = num(raw.price);
  if (price === null) return null;
  return {
    symbol: raw.symbol,
    name: str(raw.name),
    price,
    change: num(raw.change),
    changePercent: num(raw.changePercent),
    open: num(raw.open),
    high: num(raw.high),
    low: num(raw.low),
    previousClose: num(raw.previousClose),
    bid: num(raw.bid),
    ask: num(raw.ask),
    volume: num(raw.volume),
    avgVolume: num(raw.avgVolume),
    marketCap: num(raw.marketCap),
    pe: num(raw.pe),
    eps: num(raw.eps),
    dividendYield: num(raw.dividendYield),
    week52High: num(raw.week52High),
    week52Low: num(raw.week52Low),
    beta: num(raw.beta),
    sharesOutstanding: num(raw.sharesOutstanding),
    currency: str(raw.currency),
    exchange: str(raw.exchange),
    marketState: str(raw.marketState),
    time: num(raw.time),
    source,
  };
}

/**
 * Asks each quote source in turn for the symbols no earlier one served, and returns what they
 * served, keyed by requested symbol. Each call is timed and recorded in the provider health
 * stats under the source's name. A source that throws or times out is skipped; an entry for a
 * symbol that wasn't asked for, or without a finite price, is ignored. Whatever is left over
 * is for the built-in sources.
 */
export async function quotesFromSources(
  sources: readonly QuoteSource[],
  symbols: readonly string[],
  { timeoutMs = QUOTE_SOURCE_TIMEOUT_MS }: { timeoutMs?: number } = {}
): Promise<Map<string, Quote>> {
  const served = new Map<string, Quote>();
  for (const source of sources) {
    const asked = symbols.filter((s) => !served.has(s));
    if (asked.length === 0) break;
    let answer: unknown[];
    try {
      answer = await tracked(source.name, async () => {
        const result: unknown = await withTimeout(Promise.resolve().then(() => source.quotes(asked)), timeoutMs);
        if (!Array.isArray(result)) throw new Error("quotes must resolve to an array");
        return result as unknown[];
      });
    } catch {
      continue;
    }
    const wanted = new Set(asked);
    for (const raw of answer) {
      if (typeof raw !== "object" || raw === null) continue;
      const { symbol } = raw as { symbol?: unknown };
      if (typeof symbol !== "string" || !wanted.has(symbol) || served.has(symbol)) continue;
      const quote = toQuote(raw as MarketDataQuote, source.name);
      if (quote) served.set(symbol, quote);
    }
  }
  return served;
}

/** How long the core waits for one source's Price Bars or option chain before asking the next. */
export const MARKET_DATA_SOURCE_TIMEOUT_MS = QUOTE_SOURCE_TIMEOUT_MS;

type RawBar = { time: number; open: number; high: number; low: number; close: number; volume?: unknown };

function isBar(raw: unknown): raw is RawBar {
  if (typeof raw !== "object" || raw === null) return false;
  const b = raw as Record<string, unknown>;
  return ["time", "open", "high", "low", "close"].every((k) => num(b[k]) !== null);
}

/**
 * Asks one source for Price Bars and returns its usable ones (as `Candle`s), oldest first and one
 * per time. Throws when the source throws, times out, or has no usable bar for the request,
 * so the caller's fallback chain (which records the call under the source's name) moves on
 * to the next source. A bar without finite prices is dropped; a missing volume is 0.
 */
export async function priceBarsFromSource(
  source: PriceBarSource,
  request: MarketDataBarsRequest,
  { timeoutMs = MARKET_DATA_SOURCE_TIMEOUT_MS }: { timeoutMs?: number } = {}
): Promise<Candle[]> {
  const answer: unknown = await withTimeout(Promise.resolve().then(() => source.priceBars({ ...request })), timeoutMs);
  if (!Array.isArray(answer)) throw new Error("priceBars must resolve to an array");
  const byTime = new Map<number, Candle>();
  for (const raw of answer) {
    if (!isBar(raw)) continue;
    const { time, open, high, low, close } = raw;
    byTime.set(time, { time, open, high, low, close, volume: num(raw.volume) ?? 0 });
  }
  if (byTime.size === 0) throw new Error(`no ${request.interval} bars for ${request.symbol}`);
  return [...byTime.values()].sort((a, b) => a.time - b.time);
}

/** How long an option chain a plugin's source served is reused, like the built-in chains. */
export const OPTION_CHAIN_SOURCE_TTL_MS = 60_000;

/** A plugin's contract as the core's row, or null without a finite strike. `inTheMoney`, when
 * the plugin leaves it out, is worked out from the strike and the underlying price. */
function toOptionRow(raw: unknown, type: "call" | "put", underlyingPrice: number | null): NasdaqOptionRow | null {
  if (typeof raw !== "object" || raw === null) return null;
  const c = raw as Partial<Record<keyof MarketDataOptionContract, unknown>>;
  const strike = num(c.strike);
  if (strike === null) return null;
  const inTheMoney =
    typeof c.inTheMoney === "boolean"
      ? c.inTheMoney
      : underlyingPrice !== null && (type === "call" ? underlyingPrice > strike : underlyingPrice < strike);
  return {
    strike,
    lastPrice: num(c.lastPrice),
    bid: num(c.bid),
    ask: num(c.ask),
    volume: num(c.volume),
    openInterest: num(c.openInterest),
    inTheMoney,
    delta: num(c.delta),
    gamma: num(c.gamma),
    theta: num(c.theta),
    vega: num(c.vega),
    impliedVolatility: num(c.impliedVolatility),
  };
}

const ISO_DATE = /^\d{4}-\d{2}-\d{2}$/;

/**
 * An option chain as the core serves it (#189): one expiration's rows, with the Market Data
 * Source that served it (`plugin:<id>`, `nasdaq` or `yahoo`, as in the provider health stats)
 * and whether its prices are delayed.
 */
export type SourcedOptionChain = NasdaqChain & { source: string; delayed: boolean };

/** A plugin's chain as the core's, or null when it doesn't answer the request. It is delayed
 * unless the plugin said it isn't (`delayed: false`). */
function toChain(raw: unknown, request: MarketDataOptionChainRequest, source: string): SourcedOptionChain | null {
  if (typeof raw !== "object" || raw === null) return null;
  const c = raw as Record<string, unknown>;
  const expiration = c.expiration;
  if (typeof expiration !== "string" || !ISO_DATE.test(expiration)) return null;
  if (request.expiry !== undefined && expiration !== request.expiry) return null;
  const underlyingPrice = num(c.underlyingPrice);
  const rows = (list: unknown, type: "call" | "put") =>
    (Array.isArray(list) ? list : [])
      .map((raw) => toOptionRow(raw, type, underlyingPrice))
      .filter((r): r is NasdaqOptionRow => r !== null);
  const calls = rows(c.calls, "call");
  const puts = rows(c.puts, "put");
  if (calls.length === 0 && puts.length === 0) return null;
  const dates = Array.isArray(c.expirationDates)
    ? c.expirationDates.filter((d): d is string => typeof d === "string" && ISO_DATE.test(d))
    : [];
  return {
    symbol: request.symbol,
    underlyingPrice,
    expirationDates: [...new Set([...dates, expiration])].sort(),
    selectedDate: expiration,
    calls,
    puts,
    source,
    delayed: c.delayed !== false,
  };
}

/**
 * Asks each option chain source in turn for one symbol's chain, and returns the first usable
 * answer, labelled with the source's name and delayed unless the source said `delayed: false`
 * (#189), or null when none serves it (then the built-in sources do). Each call is timed and
 * recorded in the provider health stats under the source's name. A source that throws or
 * times out, answers null, answers a different expiration than the one asked for, or a chain
 * with no contract that has a finite strike, is skipped. An answer is reused for
 * OPTION_CHAIN_SOURCE_TTL_MS under a key naming the sources asked, in order, so a chain cached
 * before a plugin was switched off, or before the sources were reordered on the Plugins page
 * (eodgooch/OpenTerminal#195), is never served; while they stay the same the cached chain is served before any
 * source is asked, so a source that keeps failing doesn't hold it up. The rows' greeks are
 * passed through as given; the caller works out any missing delta.
 */
export async function optionChainFromSources(
  sources: readonly OptionChainSource[],
  request: MarketDataOptionChainRequest,
  { timeoutMs = MARKET_DATA_SOURCE_TIMEOUT_MS }: { timeoutMs?: number } = {}
): Promise<SourcedOptionChain | null> {
  if (sources.length === 0) return null;
  // `sourced-option-chain:`, not the `option-chain:` of chains cached before #189, which name no source.
  const key = `sourced-option-chain:${sources.map((s) => s.name).join(",")}:${request.symbol}:${request.expiry ?? ""}`;
  const hit = cacheGet<SourcedOptionChain>(key);
  if (hit) return hit;
  for (const source of sources) {
    let chain: SourcedOptionChain | null;
    try {
      chain = await tracked(source.name, async () => {
        const answer: unknown = await withTimeout(
          Promise.resolve().then(() => source.optionChains({ ...request })),
          timeoutMs
        );
        return toChain(answer, request, source.name);
      });
    } catch {
      continue;
    }
    if (chain) {
      cacheSet(key, chain, OPTION_CHAIN_SOURCE_TTL_MS);
      return chain;
    }
  }
  return null;
}
