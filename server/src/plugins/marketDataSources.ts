// The Market Data Source registry (Plugin API 1.2.0, ADR-0011, #193). A plugin's server entry
// registers one source naming the data kinds it serves; while the plugin is switched on, the
// core asks it first for those kinds and the built-in sources are the fallback.
//
// Only quotes are routed so far. A later kind (Price Bars, option chains) adds a key to
// MARKET_DATA_KINDS, an optional function to MarketDataSource and a `<kind>Sources()` here;
// nothing a plugin already does changes. Sources are kept in registration order, which is the
// `plugins` config order; a user-set order in Settings › Plugins (#195) can reorder them here.
import { MARKET_DATA_KINDS, type MarketDataQuote, type MarketDataSource } from "@openterminal/plugin-api";
import { tracked } from "../providers/registry.js";
import type { Quote } from "../providers/yahoo.js";

type QuoteFetcher = NonNullable<MarketDataSource["quotes"]>;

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

export interface MarketDataSourceRegistry {
  register(entry: RegisteredMarketDataSource): void;
  /** Every switched-on plugin's quote source, first choice first. */
  quoteSources(): QuoteSource[];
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

export function createMarketDataSourceRegistry(): MarketDataSourceRegistry {
  const entries: RegisteredMarketDataSource[] = [];
  return {
    register(entry) {
      entries.push(entry);
    },
    quoteSources() {
      return entries.flatMap(({ pluginId, enabled, source }) =>
        source.quotes && enabled() ? [{ name: marketDataSourceName(pluginId), quotes: source.quotes }] : []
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
      throw new Error(`its Market Data Source names "${key}", a kind this OpenTerminal doesn't route (it routes: ${routed})`);
    }
  }
  // Routed kinds are read with `[]`, so a class instance's methods count too.
  const kinds = MARKET_DATA_KINDS.filter((kind) => fields[kind] !== undefined);
  if (kinds.length === 0) throw new Error(`a Market Data Source must serve at least one kind (${routed})`);
  for (const kind of kinds) {
    if (typeof fields[kind] !== "function") throw new Error(`its Market Data Source's "${kind}" must be a function`);
  }
  // A copy with each function bound to the plugin's object, so a kind added to that object
  // later never reaches the core unchecked, and a class's methods keep their `this`.
  return Object.fromEntries(
    kinds.map((kind) => [kind, (fields[kind] as (...args: unknown[]) => unknown).bind(source)])
  ) as MarketDataSource;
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
