// @ts-check
// The Robinhood Plugin's Price Bar Market Data Source (#128): `get_equity_historicals` with the first
// Admin's sign-in, at the pace all market data shares (marketDataCalls.js).
//
// The core stores bars at four Bar Intervals and shapes every chart from them, so only these are
// served, each from the Robinhood interval whose bars start where the core's do:
// - 1m from `minute` (#159);
// - 5m from `5minute`;
// - 1h from `30minute`, put together here. Robinhood's own `hour` bars start on the clock hour, so
//   one would mix the half hour before the open with the one after it. The other sources' hours
//   start at the open, as these do;
// - 1d from `day`, whose bars start at the UTC midnight of their trading day, as the core's do.
//
// Robinhood answers completed bars only, and the core wants the one still forming too. So the time
// since the last completed bar is asked for in short bars (LIVE) and put together into it. A refresh,
// which starts a few bars back, is asked for in short bars alone, in one call.
// Today's daily bar is made only while `core` is open. Robinhood's own comes after 00:00 UTC, and until
// then it would lack the closing auction; the core asks the other sources for a day that is missing.
//
// A range is answered whole or not at all: one that needs more calls than there is time for, or whose
// calls don't all come back, fails, and the core asks the next source. Only today's daily bar may be
// missing from an answer, since the core then gets that from another source.
//
// All Market Sessions are served (`24_5`), the only bounds with overnight bars. That has bars from
// 20:00 to 21:00 ET too, which the market calendar counts as closed (#118): they are passed on, and
// what is shown of them is the core's to say. A bar's `session` isn't read, since it differs between
// bounds.
import { coreHours, etClock, marketSession } from "@crimsoncowlabs/el-dorado-market-calendar";
import { decimal, unreadable } from "./accountData.js";
import { RobinhoodError } from "./http.js";
import { NOT_SERVED_MS, PACE_MS, WAIT_MS, aboutTheCall, inTime, marketDataSymbol, tooLate } from "./marketDataCalls.js";

/** @typedef {import("@crimsoncowlabs/el-dorado-plugin-api").MarketDataBar} Bar */
/** @typedef {import("@crimsoncowlabs/el-dorado-plugin-api").MarketDataBarsRequest} BarsRequest */
/** One of Robinhood's intervals, and the most days of it in one call. @typedef {{ name: string; seconds: number; maxDays: number }} Interval */
/** One call: the bars from `start` to `end`, or to now, in epoch seconds. @typedef {{ interval: Interval; bounds: string; start: number; end?: number }} Call */
/** The calls for a request: `needed` must all be answered; `today`, for today's daily bar, may fail. @typedef {{ needed: Call[]; today: Call | null }} Plan */

const HOUR = 3_600;
const DAY = 86_400;

/** @type {Interval} */
const MINUTE = { name: "minute", seconds: 60, maxDays: 3 };
/** @type {Interval} */
const FIFTEEN_SECONDS = { name: "15second", seconds: 15, maxDays: 0.75 };
// Robinhood takes at most 5,000 bars a call, counted in the hours its bounds cover. These stay under
// that for `24_5`, the longest: every hour of 5 days a week, and Sunday's from 20:00 ET.
/** @type {Record<BarsRequest["interval"], Interval>} */
const HISTORY = {
  "1m": MINUTE,
  "5m": { name: "5minute", seconds: 300, maxDays: 21 },
  "1h": { name: "30minute", seconds: 1_800, maxDays: 140 },
  "1d": { name: "day", seconds: DAY, maxDays: 18 * 365 },
};
/** The short bars a forming bar is made of. @type {Record<BarsRequest["interval"], Interval>} */
const LIVE = { "1m": FIFTEEN_SECONDS, "5m": FIFTEEN_SECONDS, "1h": MINUTE, "1d": MINUTE };

/**
 * Daily history from before this goes to the next source: Robinhood's real bars for SPY start in
 * September 1999 and the ones before are made up (#122), so the rest of a full history would be missing.
 */
const DAILY_SINCE = Date.UTC(2000, 0, 1) / 1000;

/** @param {number} time @param {number} step */
const floorTo = (time, step) => Math.floor(time / step) * step;
/** @param {number} time epoch seconds */
const rfc3339 = (time) => new Date(time * 1000).toISOString().replace(".000Z", "Z");

/**
 * Where the 1h bar a time falls in starts: hours count from the open in `core`, and are the clock's
 * outside it, so no bar mixes two sessions.
 * @param {number} time epoch seconds
 */
function hourStart(time) {
  const at = new Date(time * 1000);
  const core = coreHours(at);
  const { minutes } = etClock(at);
  if (!core || minutes < core.open || minutes >= core.close) return floorTo(time, HOUR);
  return floorTo(time, 60) - ((minutes - core.open) % 60) * 60;
}

/** @type {Record<BarsRequest["interval"], (time: number) => number>} */
const START_OF = {
  "1m": (time) => floorTo(time, 60),
  "5m": (time) => floorTo(time, 300),
  "1h": hourStart,
  "1d": (time) => floorTo(time, DAY),
};

/** A range in calls of at most what one takes. @param {Interval} interval @param {string} bounds @param {number} start @param {number} end @returns {Call[]} */
function callsFor(interval, bounds, start, end) {
  /** @type {Call[]} */
  const calls = [];
  for (let at = start; at < end; at += interval.maxDays * DAY) calls.push({ interval, bounds, start: at, end: Math.min(at + interval.maxDays * DAY, end) });
  return calls;
}

/** @param {BarsRequest} request @param {number} now epoch seconds @returns {Plan} */
function planFor({ interval, from, to = Infinity, sessions }, now) {
  const history = HISTORY[interval];
  const live = LIVE[interval];
  const daily = interval === "1d";
  const bounds = sessions === "all" && !daily ? "24_5" : "regular";
  const session = marketSession(new Date(now * 1000)).equity;
  /** Up to here Robinhood's bars are complete. */
  const complete = floorTo(now, history.seconds);
  const isForming = to > complete && (bounds === "regular" ? session === "core" : session !== "closed");
  const liveFrom = floorTo(from, live.seconds);
  /** Up to here the short ones are. An empty range is an error to Robinhood, so none is asked for. */
  const liveTo = floorTo(now, live.seconds);
  if (!daily && isForming && now - liveFrom <= live.maxDays * DAY) {
    return { needed: liveFrom < liveTo ? [{ interval: live, bounds, start: liveFrom }] : [], today: null };
  }

  // To the end of the last bar that starts before `to`, an hour's two halves included.
  const end = Math.min(complete, to === Infinity ? Infinity : Math.ceil((to + (interval === "1h" ? HOUR : 0)) / history.seconds) * history.seconds);
  const formingFrom = Math.max(complete, liveFrom);
  const forming = isForming && formingFrom < liveTo ? { interval: live, bounds, start: formingFrom } : null;
  const needed = callsFor(history, bounds, floorTo(from, history.seconds), end);
  if (daily) return { needed, today: forming };
  // Without it the last hour could be half of one, and the core would take a stored forming bar away.
  return { needed: forming ? [...needed, forming] : needed, today: null };
}

/**
 * get_equity_historicals' bars for one symbol, without those Robinhood made up to fill a gap, or
 * null when it doesn't know the symbol.
 * @param {any} data @param {string} symbol @param {Call} call @returns {Bar[] | null}
 */
function readBars(data, symbol, { interval, bounds }) {
  if (data?.results !== null && !Array.isArray(data?.results)) throw unreadable("Price Bars");
  if (data.not_found?.includes?.(symbol)) return null;
  const result = (data.results ?? []).find((/** @type {any} */ r) => r?.symbol === symbol);
  // With no complete bar in the range there is no result at all.
  if (!result) return [];
  // Bars of another length, or of other hours, would draw a wrong chart.
  if (result.interval !== interval.name || result.bounds !== bounds) throw unreadable("Price Bars");
  return (result.bars ?? []).flatMap((/** @type {any} */ raw) => {
    if (!raw || raw.interpolated) return [];
    const time = Date.parse(raw.begins_at) / 1000;
    const [open, high, low, close] = [raw.open_price, raw.high_price, raw.low_price, raw.close_price].map((price) => decimal(price) ?? 0);
    if (!Number.isFinite(time) || Math.min(open, high, low, close) <= 0) throw unreadable("Price Bars");
    return [{ time, open, high, low, close, volume: decimal(raw.volume) ?? 0 }];
  });
}

/** Puts bars together into longer ones, each starting where `startOf` says. @param {Bar[]} bars @param {(time: number) => number} startOf @returns {Bar[]} oldest first */
function together(bars, startOf) {
  /** @type {Bar[]} */
  const out = [];
  for (const bar of [...bars].sort((a, b) => a.time - b.time)) {
    const time = startOf(bar.time);
    const last = out.at(-1);
    if (last?.time !== time) {
      out.push({ ...bar, time });
      continue;
    }
    last.high = Math.max(last.high, bar.high);
    last.low = Math.min(last.low, bar.low);
    last.close = bar.close;
    last.volume = (last.volume ?? 0) + (bar.volume ?? 0);
  }
  return out;
}

/** @param {{ calls: import("./marketDataCalls.js").MarketDataCalls; now?: () => number }} options */
export function createPriceBarSource({ calls, now = Date.now }) {
  /**
   * What Robinhood had nothing for, by symbol and Bar Interval, and why when it said, until it may be
   * asked again: by the client's own session, so a new sign-in starts afresh.
   * @type {WeakMap<object, Map<string, { until: number; error: unknown }>>}
   */
  const notServed = new WeakMap();

  return {
    /** @param {BarsRequest} request @returns {Promise<Bar[]>} */
    async priceBars(request) {
      const { interval, from, to = Infinity } = request;
      const symbol = marketDataSymbol(request.symbol);
      if (symbol === null || !Object.hasOwn(HISTORY, interval)) return [];
      if (interval === "1d" && from < DAILY_SINCE) throw new RobinhoodError("failed", "Robinhood's daily Price Bars don't reach back that far.");
      const signIn = calls.signIn("Price Bars");
      const held = calls.heldOff(signIn, "Price Bars");
      if (held) throw held;
      const key = `${symbol}:${interval}`;
      const missing = notServed.get(signIn) ?? new Map();
      notServed.set(signIn, missing);
      for (const [k, { until }] of missing) if (until <= now()) missing.delete(k);
      const known = missing.get(key);
      if (known?.error) throw known.error;
      if (known) return [];

      const { needed, today } = planFor(request, now() / 1000);
      // Each call waits behind those already waiting. With no time for them all even at best, the next source is asked at once.
      if (((calls.waiting(signIn, "Price Bars") + 1) * needed.length - 1) * PACE_MS >= WAIT_MS) {
        throw new RobinhoodError("failed", "Robinhood can't be asked for these Price Bars in time.");
      }

      let over = false;
      /** Whether the last call was made, and not failed with the others waiting. */
      let made = false;
      /** @param {Call} call */
      const ask = (call) => {
        made = false;
        const args = {
          symbols: [symbol],
          interval: call.interval.name,
          bounds: call.bounds,
          start_time: rfc3339(call.start),
          ...(call.end === undefined ? {} : { end_time: rfc3339(call.end) }),
          // As the other sources' bars are: for splits, and not for dividends.
          adjustment_type: "split",
        };
        return calls.call(signIn, "Price Bars", "get_equity_historicals", () => ((made = !over) ? args : null), (data) => readBars(data, symbol, call));
      };
      /** @type {Bar[]} */
      const bars = [];
      let whole = false;
      const asking = (async () => {
        try {
          for (const call of needed) {
            const part = await ask(call);
            if (over) return;
            if (part === null) return void missing.set(key, { until: now() + NOT_SERVED_MS, error: null });
            bars.push(...part);
          }
        } catch (err) {
          // Not asked again at once, so one symbol the tool turns down doesn't stop the others' bars.
          if (made && aboutTheCall(err)) missing.set(key, { until: now() + NOT_SERVED_MS, error: err });
          throw err;
        }
        whole = true;
        if (today) bars.push(...((await ask(today).catch(() => null)) ?? []));
      })();
      const answered = await inTime(asking).finally(() => (over = true));
      if (!answered && !whole) throw tooLate();
      // A bar that starts before `from` was asked for in part only.
      return whole ? together(bars, START_OF[interval]).filter(({ time }) => time >= from && time < to) : [];
    },
  };
}
