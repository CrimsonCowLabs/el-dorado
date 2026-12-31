import type { CryptoRow } from "./coingecko.js";
import type { Quote, Candle } from "./yahoo.js";

const NAMES: Record<string, string> = {
  BTCUSDT: "Bitcoin", ETHUSDT: "Ethereum", SOLUSDT: "Solana", BNBUSDT: "BNB",
  XRPUSDT: "XRP", ADAUSDT: "Cardano", DOGEUSDT: "Dogecoin", AVAXUSDT: "Avalanche",
  DOTUSDT: "Polkadot", LINKUSDT: "Chainlink", LTCUSDT: "Litecoin", MATICUSDT: "Polygon",
};

/** Plain tickers (BTC, ETH, ...) this app treats as crypto for routing quotes/history. */
export const CRYPTO_SYMBOLS = new Set(Object.keys(NAMES).map((s) => s.replace("USDT", "")));

const FETCH_TIMEOUT_MS = Number(process.env.PROVIDER_FETCH_TIMEOUT_MS) || 9000;

/** Fallback crypto board built from Binance public 24hr tickers (no key required). */
export async function markets(): Promise<CryptoRow[]> {
  const symbols = Object.keys(NAMES);
  const url =
    "https://api.binance.com/api/v3/ticker/24hr?symbols=" + encodeURIComponent(JSON.stringify(symbols));
  const res = await fetch(url, { signal: AbortSignal.timeout(FETCH_TIMEOUT_MS) });
  if (!res.ok) throw new Error(`binance ${res.status}`);
  const rows: any[] = await res.json();
  return rows
    .map((r) => ({
      id: r.symbol,
      symbol: r.symbol.replace("USDT", ""),
      name: NAMES[r.symbol] ?? r.symbol,
      price: +r.lastPrice,
      changePercent24h: +r.priceChangePercent,
      marketCap: null,
      volume24h: +r.quoteVolume,
      rank: null,
      sparkline: [],
    }))
    .sort((a, b) => (b.volume24h ?? 0) - (a.volume24h ?? 0));
}

export async function orderBook(symbol: string, limit = 20): Promise<{ bids: [string, string][]; asks: [string, string][] }> {
  const pair = encodeURIComponent(symbol.toUpperCase() + "USDT");
  const res = await fetch(`https://api.binance.com/api/v3/depth?symbol=${pair}&limit=${limit}`, {
    signal: AbortSignal.timeout(FETCH_TIMEOUT_MS),
  });
  if (!res.ok) throw new Error(`binance ${res.status}`);
  const d = await res.json();
  return { bids: d.bids ?? [], asks: d.asks ?? [] };
}

/** Single-symbol quote so crypto tickers can flow through the same /api/quotes path as stocks. */
export async function quote(symbol: string): Promise<Quote> {
  const pair = symbol.toUpperCase() + "USDT";
  const res = await fetch(`https://api.binance.com/api/v3/ticker/24hr?symbol=${encodeURIComponent(pair)}`, {
    signal: AbortSignal.timeout(FETCH_TIMEOUT_MS),
  });
  if (!res.ok) throw new Error(`binance ticker ${res.status}`);
  const d = await res.json();
  return {
    symbol: symbol.toUpperCase(),
    name: NAMES[pair] ?? symbol.toUpperCase(),
    price: +d.lastPrice,
    change: +d.priceChange,
    changePercent: +d.priceChangePercent,
    open: +d.openPrice,
    high: +d.highPrice,
    low: +d.lowPrice,
    previousClose: +d.prevClosePrice,
    bid: +d.bidPrice || null,
    ask: +d.askPrice || null,
    volume: +d.volume,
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
    exchange: "Binance",
    marketState: "Open",
    time: null,
    source: "binance",
  };
}

const RANGE_TO_KLINE: Record<string, { interval: string; limit: number }> = {
  "1D": { interval: "5m", limit: 288 },
  "5D": { interval: "15m", limit: 480 },
  "1M": { interval: "1h", limit: 720 },
  "6M": { interval: "4h", limit: 1080 },
  YTD: { interval: "1d", limit: 400 },
  "1Y": { interval: "1d", limit: 365 },
  "5Y": { interval: "1w", limit: 260 },
  MAX: { interval: "1M", limit: 200 },
  // The Chart Windows at another Bar Interval (#159), at that interval: 1m a day, as 1D's 5m
  // bars are (in two requests), 30m five days, 4h thirty.
  "1D@1m": { interval: "1m", limit: 1440 },
  "5D@30m": { interval: "30m", limit: 240 },
  "1M@4h": { interval: "4h", limit: 180 },
};

/** Most klines Binance returns for one request. */
const MAX_KLINES = 1000;

/**
 * A Chart Window's klines: the latest ones at the window's interval. With
 * `barsBefore`, instead up to `barsBefore.bars` klines at the same interval
 * that open before `barsBefore.before` (epoch seconds): the warmup bars
 * before the window (eodgooch/OpenTerminal#228).
 */
export async function history(
  symbol: string,
  rangeKey: string,
  barsBefore?: { before: number; bars: number }
): Promise<Candle[]> {
  const { interval, limit } = RANGE_TO_KLINE[rangeKey] ?? RANGE_TO_KLINE["6M"];
  if (barsBefore) return klinesBefore(symbol, interval, Math.min(MAX_KLINES_BEFORE, Math.max(1, barsBefore.bars)), barsBefore.before);
  // More than one request holds (1m's day, #159): the latest ones, then those before them.
  const latest = await klines(symbol, interval, Math.min(MAX_KLINES, limit));
  if (limit <= MAX_KLINES || latest.length < MAX_KLINES) return latest;
  return [...(await klines(symbol, interval, limit - MAX_KLINES, latest[0].time)), ...latest];
}

/** The most klines one ask for those before a time pages through: a custom Bar Interval's base
 * klines over its window and warmup (#207), eight requests. */
export const MAX_KLINES_BEFORE = 8 * MAX_KLINES;

/** Up to `count` klines at `interval` opening before `before` (epoch seconds), oldest first, in as
 * many requests of MAX_KLINES as that takes, stopping where Binance has no older ones. */
async function klinesBefore(symbol: string, interval: string, count: number, before: number): Promise<Candle[]> {
  let out: Candle[] = [];
  let end = before;
  while (out.length < count) {
    const page = await klines(symbol, interval, Math.min(MAX_KLINES, count - out.length), end);
    out = [...page, ...out];
    if (page.length === 0 || page.length < Math.min(MAX_KLINES, count - out.length + page.length)) break;
    end = page[0].time;
  }
  return out;
}

/** Up to `limit` klines at `interval`, the latest ones or those opening before `before` (epoch seconds). */
async function klines(symbol: string, interval: string, limit: number, before?: number): Promise<Candle[]> {
  const pair = symbol.toUpperCase() + "USDT";
  const range = before === undefined ? `&limit=${limit}` : `&endTime=${before * 1000 - 1}&limit=${limit}`;
  const res = await fetch(
    `https://api.binance.com/api/v3/klines?symbol=${encodeURIComponent(pair)}&interval=${interval}${range}`,
    { signal: AbortSignal.timeout(FETCH_TIMEOUT_MS) }
  );
  if (!res.ok) throw new Error(`binance klines ${res.status}`);
  const rows: any[] = await res.json();
  return rows.map((r) => ({
    time: Math.round(r[0] / 1000),
    open: +r[1],
    high: +r[2],
    low: +r[3],
    close: +r[4],
    volume: +r[5],
  }));
}
