import type { Quote, Candle } from "./yahoo.js";

// A hung upstream must fail fast into the fallback/stale-cache path rather
// than blocking the fallback chain for minutes (Node's fetch has no default
// timeout). Overridable so tests can assert fast failure without real waits.
const FETCH_TIMEOUT_MS = Number(process.env.PROVIDER_FETCH_TIMEOUT_MS) || 9000;

// A single hardcoded User-Agent makes every self-hosted install share one
// fingerprint: once Nasdaq's anti-bot system flags that one UA string, the
// whole fleet of self-hosted installs gets degraded together (observed:
// sustained HTTP 403 from Nasdaq for the previous fixed UA). So pick one UA
// per server process from a small pool of plausible, current, OS/browser-
// diverse strings, staying on it until it draws a 403, at which point we
// rotate to the next untried pool entry — see rotateUserAgent() below — and
// let operators pin their own explicitly.
const UA_POOL = [
  "Mozilla/5.0 (X11; Linux x86_64; rv:141.0) Gecko/20100101 Firefox/141.0",
  "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/140.0.0.0 Safari/537.36",
  "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/139.0.0.0 Safari/537.36",
  "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/139.0.0.0 Safari/537.36 Edg/139.0.0.0",
  "Mozilla/5.0 (Macintosh; Intel Mac OS X 10.15; rv:140.0) Gecko/20100101 Firefox/140.0",
];

const pinnedUA = process.env.NASDAQ_USER_AGENT?.trim() || null;
// Shuffled once per process: the order we try pool entries in if the current
// one turns out to be blocked. Pinned installs never rotate.
const uaOrder = pinnedUA ? [pinnedUA] : [...UA_POOL].sort(() => Math.random() - 0.5);
let uaOrderIndex = 0;
let UA = uaOrder[0];

// A UA can be blocked from the start (e.g. shared/sandboxed egress IPs that
// already tripped Nasdaq's throttle for that exact string) rather than only
// becoming blocked over time, so a 403 can't be assumed to mean real
// blocking until every pool entry has been tried.
function rotateUserAgent(): boolean {
  if (uaOrderIndex >= uaOrder.length - 1) return false;
  uaOrderIndex++;
  UA = uaOrder[uaOrderIndex];
  return true;
}

// Polite concurrency limiter — Nasdaq's public API has no documented limit,
// but we stay gentle to avoid tripping bot-detection under bursty load.
const MAX_CONCURRENT = 6;
let active = 0;
const waiters: Array<() => void> = [];

async function acquire(): Promise<void> {
  if (active >= MAX_CONCURRENT) await new Promise<void>((resolve) => waiters.push(resolve));
  active++;
}
function release(): void {
  active--;
  waiters.shift()?.();
}

// Once the whole UA pool has drawn 403s, the block is on this IP, not a UA
// string. Back off (30s, 60s, ... capped at 5m) instead of re-probing on every
// poll, which only prolongs the block and burns a full UA-rotation per call.
let cooldownUntil = 0;
let consecutive403s = 0;

async function nfetch(url: string): Promise<any> {
  // Bounded by the UA pool size: each pass either returns, throws, or rotates
  // to a not-yet-tried UA and loops, so this can run at most uaOrder.length times.
  for (;;) {
    if (Date.now() < cooldownUntil) {
      throw new Error("nasdaq blocked (cooling down after 403s)");
    }
    // Captured before the request so a concurrent rotation (several in-flight
    // requests can 403 off the same blocked UA at once, since MAX_CONCURRENT
    // allows multiple requests in flight, including the two quote() fires per
    // symbol) can be told apart from a fresh block below.
    const usedUA = UA;
    const headers: Record<string, string> = {
      "User-Agent": usedUA,
      Accept: "application/json",
      Origin: "https://www.nasdaq.com",
      Referer: "https://www.nasdaq.com/",
    };
    await acquire();
    try {
      const res = await fetch(url, { headers, signal: AbortSignal.timeout(FETCH_TIMEOUT_MS) });
      if (!res.ok) {
        if (res.status === 403) {
          // If another concurrent request already rotated past the UA this
          // request used, don't rotate again for the same block event —
          // just retry with whatever UA is now current. Only rotate when
          // this request is the first to see that `usedUA` is blocked.
          if (UA !== usedUA || rotateUserAgent()) continue;
          consecutive403s++;
          cooldownUntil = Date.now() + Math.min(30_000 * consecutive403s, 5 * 60_000);
        }
        throw new Error(`nasdaq ${res.status} for ${url}`);
      }
      consecutive403s = 0;
      const json = await res.json();
      if (!json?.data) throw new Error(`nasdaq: no data in response for ${url}`);
      return json.data;
    } finally {
      release();
    }
  }
}

const money = (s: unknown): number | null => {
  if (typeof s !== "string") return null;
  const n = Number(s.replace(/[$,]/g, ""));
  return isFinite(n) ? n : null;
};

// Nasdaq's quote/chart endpoints require the correct assetclass and return no
// data for the wrong one (e.g. an ETF queried as "stocks"). Rather than guess,
// we ask Nasdaq's symbol lookup, which reports the real asset type.
const KNOWN_ETFS = new Set([
  "SPY", "DIA", "QQQ", "GLD", "USO", "UUP", "IWM", "VTI", "TLT",
  // EU macro widget index proxies (see routes/market.ts EU_INDEX_PROXIES)
  "FEZ", "IEUR", "EWG", "EWU", "EWQ", "EWI",
]);

/** The asset classes Nasdaq's quote and chart endpoints are asked under. A US mutual fund
 * (FXAIX and the like, #102) is priced once a day, at its NAV. */
type AssetClass = "stocks" | "etf" | "mutualfunds";

/** The asset class for the symbol lookup's `asset` ("STOCKS", "ETF", "MUTUALFUNDS", ...). */
function assetClassOf(asset: unknown): AssetClass {
  switch (String(asset).toUpperCase()) {
    case "ETF":
      return "etf";
    case "MUTUALFUNDS":
      return "mutualfunds";
    default:
      return "stocks";
  }
}

// Asset class is effectively static per symbol, so resolutions are memoized for
// the process lifetime to avoid a lookup on every quote/history request.
const assetClassCache = new Map<string, AssetClass>();

/**
 * Whether Nasdaq has already found `symbol` to be a mutual fund, priced once a day at its NAV
 * (#102). Asks nothing: a symbol not yet quoted or charted through Nasdaq is false.
 */
export function isNavPriced(symbol: string): boolean {
  return assetClassCache.get(symbol.toUpperCase()) === "mutualfunds";
}

/**
 * The asset class Nasdaq's symbol lookup reports for `symbol` (memoized), or null when the lookup
 * doesn't list it or can't be reached.
 */
async function lookUpAssetClass(symbol: string): Promise<AssetClass | null> {
  const sym = symbol.toUpperCase();
  const cached = assetClassCache.get(sym);
  if (cached) return cached;
  try {
    const rows: any[] = await nfetch(
      `https://api.nasdaq.com/api/autocomplete/slookup/10?search=${encodeURIComponent(sym)}&limit=10`
    );
    const match = rows.find((r) => String(r.symbol).toUpperCase() === sym);
    if (match) {
      const assetclass = assetClassOf(match.asset);
      assetClassCache.set(sym, assetclass);
      return assetclass;
    }
  } catch {
    // Lookup unavailable: the asset class is unknown.
  }
  return null;
}

/**
 * Whether `symbol` is a US mutual fund, priced once a day at its NAV (#102), asking Nasdaq's
 * symbol lookup when it hasn't been found yet (as after a restart, or when another quote source
 * answered first). False when the lookup can't tell: unknown is never taken for a fund.
 */
export async function isMutualFund(symbol: string): Promise<boolean> {
  return (await lookUpAssetClass(symbol)) === "mutualfunds";
}

async function resolveAssetClass(symbol: string): Promise<AssetClass> {
  return (await lookUpAssetClass(symbol)) ?? (KNOWN_ETFS.has(symbol.toUpperCase()) ? "etf" : "stocks");
}

/**
 * A mutual fund's quote is its latest NAV, which posts after the close and is
 * dated ("DATA AS OF Dec 15, 2026"). The day it is for becomes the quote's time,
 * 21:00 UTC on it (16:00 or 17:00 ET, the same ET day either way), so a NAV still
 * yesterday's is never taken for today's close. Null when there's no date.
 */
function navTime(timestamp: unknown): number | null {
  const m = String(timestamp ?? "").match(/([A-Za-z]{3})[a-z]* (\d{1,2}), (\d{4})/);
  if (!m) return null;
  const month = new Date(`${m[1]} 1, 2000 UTC`).getUTCMonth();
  if (Number.isNaN(month)) return null;
  return Date.UTC(Number(m[3]), month, Number(m[2]), 21) / 1000;
}

export async function quote(symbol: string): Promise<Quote> {
  const assetclass = await resolveAssetClass(symbol);
  const [info, summary] = await Promise.all([
    nfetch(`https://api.nasdaq.com/api/quote/${encodeURIComponent(symbol)}/info?assetclass=${assetclass}`),
    nfetch(`https://api.nasdaq.com/api/quote/${encodeURIComponent(symbol)}/summary?assetclass=${assetclass}`).catch(() => null),
  ]);

  const price = money(info.primaryData?.lastSalePrice);
  const nav = assetclass === "mutualfunds";
  const prevClose = money(info.primaryData?.previousClose) ?? money(summary?.summaryData?.PreviousClose?.value);
  const change = money(info.primaryData?.netChange);
  const pctChange = typeof info.primaryData?.percentageChange === "string"
    ? Number(info.primaryData.percentageChange.replace(/[%+]/g, ""))
    : null;

  const [dayLow, dayHigh] = (info.keyStats?.dayrange?.value ?? "").split(" - ").map((s: string) => money(s));
  const [wLow, wHigh] = (info.keyStats?.fiftyTwoWeekHighLow?.value ?? "").split(" - ").map((s: string) => money(s));

  const marketCap = money(summary?.summaryData?.MarketCap?.value?.replace(/,/g, ""));
  const avgVolume = money(summary?.summaryData?.AverageVolume?.value?.replace(/,/g, ""));
  const yieldPct = summary?.summaryData?.Yield?.value ? Number(String(summary.summaryData.Yield.value).replace("%", "")) : null;

  return {
    symbol,
    name: info.companyName ?? null,
    price,
    change,
    changePercent: isFinite(pctChange as number) ? pctChange : null,
    // A fund's NAV is its one price of the day: its open, high and low as well.
    open: nav ? price : null,
    high: nav ? price : dayHigh ?? null,
    low: nav ? price : dayLow ?? null,
    previousClose: prevClose,
    bid: money(info.primaryData?.bidPrice),
    ask: money(info.primaryData?.askPrice),
    volume: money(String(info.primaryData?.volume ?? "").split(".")[0]),
    avgVolume,
    marketCap,
    pe: null,
    eps: null,
    dividendYield: yieldPct !== null ? yieldPct / 100 : null,
    week52High: wHigh ?? null,
    week52Low: wLow ?? null,
    beta: null,
    sharesOutstanding: null,
    currency: "USD",
    exchange: info.exchange ?? null,
    marketState: info.marketStatus ?? null,
    time: nav ? navTime(info.primaryData?.lastTradeTimestamp) : null,
    source: "nasdaq",
  };
}

function fmtDate(d: Date): string {
  return d.toISOString().slice(0, 10);
}

const RANGE_DAYS: Record<string, number> = {
  "1D": 5, "5D": 10, "1M": 35, "6M": 190, YTD: 400, "1Y": 400, "5Y": 1900, MAX: 7300,
};

export async function history(symbol: string, rangeKey: string): Promise<Candle[]> {
  const days = RANGE_DAYS[rangeKey] ?? 190;
  const to = new Date();
  return chartBetween(symbol, new Date(to.getTime() - days * 86_400_000), to);
}

/** Daily bars from `fromSec` (UTC epoch seconds) through today. Nasdaq's
 * chart endpoint takes a from/to date, so this asks for exactly that range.
 * It is an end-of-day feed: today's bar is missing until Nasdaq posts it. */
export async function dailyHistory(symbol: string, fromSec: number): Promise<Candle[]> {
  return chartBetween(symbol, new Date(fromSec * 1000), new Date());
}

async function chartBetween(symbol: string, from: Date, to: Date): Promise<Candle[]> {
  const assetclass = await resolveAssetClass(symbol);
  const data = await nfetch(
    `https://api.nasdaq.com/api/quote/${encodeURIComponent(symbol)}/chart?assetclass=${assetclass}&fromdate=${fmtDate(from)}&todate=${fmtDate(to)}`
  );
  const points: any[] = data.chart ?? [];
  const candles: Candle[] = [];
  for (const p of points) {
    const z = p.z ?? {};
    if (assetclass === "mutualfunds") {
      // A fund's chart has one value a day, its NAV, and no open, high, low or close.
      const nav = money(z.value);
      if (nav !== null) candles.push({ time: Math.round(p.x / 1000), open: nav, high: nav, low: nav, close: nav, volume: 0 });
      continue;
    }
    const o = money(z.open);
    const h = money(z.high);
    const l = money(z.low);
    const c = money(z.close);
    if (o === null || h === null || l === null || c === null) continue;
    candles.push({ time: Math.round(p.x / 1000), open: o, high: h, low: l, close: c, volume: money(z.volume) ?? 0 });
  }
  return candles;
}

export type NasdaqOptionRow = {
  strike: number | null;
  lastPrice: number | null;
  bid: number | null;
  ask: number | null;
  volume: number | null;
  openInterest: number | null;
  inTheMoney: boolean;
  // Filled in downstream by annotateChainWithDelta (see optionGreeks.ts) —
  // Nasdaq's API doesn't return delta, so this starts null here. A plugin's
  // Market Data Source may supply it (and the other greeks below), and a
  // supplied delta is kept.
  delta: number | null;
  // Optional greeks, only from a plugin's Market Data Source (ADR-0011, eodgooch/OpenTerminal#194).
  gamma?: number | null;
  theta?: number | null;
  vega?: number | null;
  /** A fraction (0.25 for 25%). Yahoo's rows carry it too. */
  impliedVolatility?: number | null;
};

export type NasdaqChain = {
  symbol: string;
  underlyingPrice: number | null;
  expirationDates: string[];
  selectedDate: string | null;
  calls: NasdaqOptionRow[];
  puts: NasdaqOptionRow[];
};

const num = (s: unknown): number | null => {
  if (typeof s !== "string" || s === "--") return null;
  const n = Number(s.replace(/,/g, ""));
  return isFinite(n) ? n : null;
};

/** One expiry's calls and puts. */
export type ExpiryChain = { calls: NasdaqOptionRow[]; puts: NasdaqOptionRow[] };

/**
 * Every expiry's option rows for one symbol, from a single upstream response.
 * Plain JSON so it can sit in the (SQLite-persisted) cache as-is; pick one
 * expiry out of it with selectExpiry().
 */
export type OptionChainSet = {
  symbol: string;
  underlyingPrice: number | null;
  expirationDates: string[];
  /** The expiry selectExpiry() returns when none is requested, or the requested one isn't in `chains`. */
  defaultDate: string | null;
  chains: Record<string, ExpiryChain>;
};

/** "December 18, 2026" (a Nasdaq expiry group's header) as 2026-12-18, or null. */
function groupDate(group: unknown): string | null {
  if (typeof group !== "string") return null;
  const m = group.match(/^([A-Za-z]+) (\d{1,2}), (\d{4})$/);
  if (!m) return null;
  const month = new Date(`${m[1]} 1, 2000 UTC`).getUTCMonth();
  if (Number.isNaN(month)) return null;
  return `${m[3]}-${String(month + 1).padStart(2, "0")}-${m[2].padStart(2, "0")}`;
}

/**
 * One Nasdaq request returns every expiry from today to +60 days, so this
 * fetches them all at once: callers wanting several expiries for a symbol
 * should fetch (and cache) this once and selectExpiry() from it.
 *
 * Expiries are keyed YYYY-MM-DD, like every expiration elsewhere. Nasdaq dates
 * its rows "Dec 18", with no year, under a header row per expiry
 * ("December 18, 2026", with no strike), so each row takes its header's date.
 */
export async function optionChainSet(symbol: string): Promise<OptionChainSet> {
  const to = new Date(Date.now() + 60 * 86_400_000);
  const assetclass = await resolveAssetClass(symbol);
  const data = await nfetch(
    `https://api.nasdaq.com/api/quote/${encodeURIComponent(symbol)}/option-chain?assetclass=${assetclass}&limit=2000&fromdate=${fmtDate(new Date())}&todate=${fmtDate(to)}`
  );
  const chains: OptionChainSet["chains"] = {};
  let group: string | null = null;
  for (const r of (data.table?.rows ?? []) as any[]) {
    group = groupDate(r.expirygroup) ?? group;
    if (!r.strike) continue;
    const expiry = /^\d{4}-\d{2}-\d{2}$/.test(r.expiryDate) ? r.expiryDate : group;
    // A row with no date to key it by can't be told apart from another expiry's: left out.
    if (expiry === null) continue;
    const chain = (chains[expiry] ??= { calls: [], puts: [] });
    const strike = num(r.strike);
    chain.calls.push({
      strike, lastPrice: num(r.c_Last), bid: num(r.c_Bid), ask: num(r.c_Ask),
      volume: num(r.c_Volume), openInterest: num(r.c_Openinterest), inTheMoney: !!r.c_colour, delta: null,
    });
    chain.puts.push({
      strike, lastPrice: num(r.p_Last), bid: num(r.p_Bid), ask: num(r.p_Ask),
      volume: num(r.p_Volume), openInterest: num(r.p_Openinterest), inTheMoney: !!r.p_colour, delta: null,
    });
  }
  const dates = Object.keys(chains);

  const priceMatch = String(data.lastTrade ?? "").match(/\$([\d.,]+)/);
  return {
    symbol,
    underlyingPrice: priceMatch ? Number(priceMatch[1].replace(/,/g, "")) : null,
    expirationDates: dates,
    defaultDate: dates[0] ?? null,
    chains,
  };
}

/**
 * The requested expiry's chain out of `set`, or `set.defaultDate`'s when
 * `expiry` is omitted or not in the set. Callers that need a specific expiry
 * must check `selectedDate` against what they asked for.
 */
export function selectExpiry(set: OptionChainSet, expiry?: string): NasdaqChain {
  const selected = expiry && Object.hasOwn(set.chains, expiry) ? expiry : set.defaultDate;
  const chain: ExpiryChain = (selected !== null && set.chains[selected]) || { calls: [], puts: [] };
  return {
    symbol: set.symbol,
    underlyingPrice: set.underlyingPrice,
    expirationDates: set.expirationDates,
    selectedDate: selected,
    calls: chain.calls,
    puts: chain.puts,
  };
}

export type EarningsSurpriseRow = {
  fiscalQtrEnd: string;
  dateReported: number; // unix seconds, UTC midnight
  eps: number | null;
  consensusForecast: number | null;
  surprisePercent: number | null;
};

/** Last several quarters of reported EPS vs consensus, newest first. */
export async function earningsSurprise(symbol: string): Promise<EarningsSurpriseRow[]> {
  const data = await nfetch(`https://api.nasdaq.com/api/company/${encodeURIComponent(symbol)}/earnings-surprise`);
  const rows: any[] = data.earningsSurpriseTable?.rows ?? [];
  return rows
    .map((r) => {
      const [m, d, y] = String(r.dateReported ?? "").split("/").map(Number);
      if (!m || !d || !y) return null;
      return {
        fiscalQtrEnd: r.fiscalQtrEnd ?? "",
        dateReported: Math.round(Date.UTC(y, m - 1, d) / 1000),
        eps: num(String(r.eps ?? "")),
        consensusForecast: num(r.consensusForecast),
        surprisePercent: num(r.percentageSurprise),
      };
    })
    .filter((r): r is EarningsSurpriseRow => r !== null);
}


