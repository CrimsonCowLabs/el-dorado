// @ts-check
// What a check run records (#121), all read-only: the full `tools/list`, quotes for SPY and
// AAPL against the local clock, SPY's historical prices at every interval and every bounds
// offered and the Market Sessions they cover, SPY's nearest-expiry option chain and where
// greeks show up, and accounts with every account's balances and positions, to see their
// shapes. Every call goes through the guarded fetch; a step whose tool isn't found, or that
// fails, is recorded as such and the run goes on.
import { etClock, marketSession } from "@crimsoncowlabs/el-dorado-market-calendar";
import { fillArgs, mapTools, propertiesOf, spanFor, startFor } from "./discover.js";
import { isOrderTool } from "./guard.js";

export const QUOTE_SYMBOLS = ["SPY", "AAPL"];
export const CHAIN_SYMBOL = "SPY";

const TIME_KEY = /(^|_)(at|time|timestamp|date|datetime|ts|t)$|At$|Time$|Timestamp$/;
const GREEK_KEY = /^(delta|gamma|theta|vega|rho|implied_?volatility|iv|greeks)$/i;
const ACCOUNT_KEY = /^(account_?(number|id)|accountNumber|accountId|account)$/i;
const OPTION_ID_KEY = /^(id|instrument_?id|option_?id|occ_?symbol|option_?symbol|instrument)$/i;
const OCC_SYMBOL = /^[A-Z]{1,6}\s*\d{6}[CP]\d{8}$/;
const ISO_DATE = /^\d{4}-\d{2}-\d{2}$/;

/** The JSON a tool result carries: its structured content, else its text parsed as JSON. @param {any} result */
export function payloadOf(result) {
  if (result?.structuredContent !== undefined) return result.structuredContent;
  const texts = (result?.content ?? []).filter((/** @type {any} */ c) => c?.type === "text").map((/** @type {any} */ c) => c.text);
  const parsed = texts.map((/** @type {string} */ text) => {
    try {
      return JSON.parse(text);
    } catch {
      return text;
    }
  });
  return parsed.length === 1 ? parsed[0] : parsed;
}

/**
 * Every leaf in `value`, with its path.
 * @param {unknown} value
 * @param {string} [path]
 * @returns {Generator<{ path: string; key: string; value: unknown; parent: any }>}
 */
export function* leaves(value, path = "$") {
  if (Array.isArray(value)) {
    for (let i = 0; i < value.length; i++) yield* leaves(value[i], `${path}[${i}]`);
  } else if (value !== null && typeof value === "object") {
    for (const [key, v] of Object.entries(value)) {
      if (v !== null && typeof v === "object") yield* leaves(v, `${path}.${key}`);
      else yield { path: `${path}.${key}`, key, value: v, parent: value };
    }
  }
}

/** An instant a field's value names, if it names one. @param {unknown} value @returns {Date | null} */
function instantOf(value) {
  if (typeof value === "number") {
    if (value > 1e12 && value < 1e14) return new Date(value);
    if (value > 1e9 && value < 1e11) return new Date(value * 1000);
    return null;
  }
  if (typeof value !== "string" || !/^\d{4}-\d{2}-\d{2}T/.test(value)) return null;
  const ms = Date.parse(value);
  return Number.isFinite(ms) ? new Date(ms) : null;
}

/**
 * The timestamps in a quote answer, each compared with the local clock when the answer came.
 * @param {unknown} payload
 * @param {Date} localTime
 */
export function quoteTimestamps(payload, localTime) {
  const out = [];
  for (const leaf of leaves(payload)) {
    if (!TIME_KEY.test(leaf.key)) continue;
    const at = instantOf(leaf.value);
    if (at) out.push({ path: leaf.path, value: leaf.value, utc: at.toISOString(), behindLocalClockSeconds: Math.round((localTime.getTime() - at.getTime()) / 100) / 10 });
  }
  return out;
}

/**
 * The bars in a historical-prices answer: the times of every object in an array that has one,
 * and the Market Session (market calendar, ADR-0012) each starts in.
 * @param {unknown} payload
 */
export function barSessions(payload) {
  /** @type {Date[]} */
  const times = [];
  /** @param {unknown} value */
  const visit = (value) => {
    if (Array.isArray(value)) {
      for (const item of value) {
        if (item && typeof item === "object" && !Array.isArray(item)) {
          const key = Object.keys(item).find((k) => TIME_KEY.test(k) && instantOf(/** @type {any} */ (item)[k]));
          if (key) times.push(/** @type {Date} */ (instantOf(/** @type {any} */ (item)[key])));
          else visit(item);
        } else visit(item);
      }
    } else if (value !== null && typeof value === "object") for (const v of Object.values(value)) visit(v);
  };
  visit(payload);
  /** @type {Record<string, number>} */
  const sessions = {};
  for (const time of times) {
    const { equity } = marketSession(time);
    sessions[equity] = (sessions[equity] ?? 0) + 1;
  }
  const sorted = [...times].sort((a, b) => a.getTime() - b.getTime());
  return {
    bars: times.length,
    first: sorted[0]?.toISOString() ?? null,
    last: sorted[sorted.length - 1]?.toISOString() ?? null,
    sessions,
    coversExtended: Boolean(sessions.early || sessions.late),
    coversOvernight: Boolean(sessions.overnight),
  };
}

/** Whether an answer carries any greek with a value. @param {unknown} payload */
export function hasGreeks(payload) {
  for (const leaf of leaves(payload)) if (GREEK_KEY.test(leaf.key) && leaf.value !== null && leaf.value !== "") return true;
  // a `greeks` object whose fields are all leaves
  for (const leaf of leaves(payload)) if (/greeks/i.test(leaf.path) && leaf.value !== null) return true;
  return false;
}

/** The nearest date (YYYY-MM-DD) on or after `today` anywhere in an answer. @param {unknown} payload @param {string} today */
export function nearestExpiry(payload, today) {
  /** @type {string[]} */
  const dates = [];
  /** @param {unknown} v */
  const add = (v) => {
    if (typeof v === "string" && ISO_DATE.test(v) && v >= today) dates.push(v);
  };
  /** @param {unknown} value */
  const visit = (value) => {
    if (Array.isArray(value)) value.forEach(visit);
    else if (value !== null && typeof value === "object") Object.values(value).forEach(visit);
    else add(value);
  };
  visit(payload);
  return dates.sort()[0] ?? null;
}

/** The first option contract named in an answer: its OCC symbol and its id. @param {unknown} payload */
export function firstOption(payload) {
  let occ;
  let id;
  for (const leaf of leaves(payload)) {
    if (typeof leaf.value !== "string") continue;
    if (!occ && OCC_SYMBOL.test(leaf.value)) occ = leaf.value;
    if (!id && OPTION_ID_KEY.test(leaf.key) && !OCC_SYMBOL.test(leaf.value)) id = leaf.value;
  }
  return { occ, id: id ?? occ };
}

/**
 * The contract whose strike is nearest the underlying's `price`, else the first one named.
 * Robinhood's contracts come in no strike order, and the deep in-the-money one the spike asked
 * about first (#122) had null greeks.
 * @param {unknown} payload
 * @param {number | null} price
 */
export function nearestTheMoney(payload, price) {
  let nearest = Infinity;
  /** @type {unknown} */
  let contract;
  for (const leaf of price === null ? [] : leaves(payload)) {
    if (!/^strike(_?price)?$/i.test(leaf.key)) continue;
    const distance = Math.abs(Number(leaf.value) - Number(price));
    if (distance < nearest) {
      nearest = distance;
      contract = leaf.parent;
    }
  }
  const found = firstOption(contract);
  return found.id ? found : firstOption(payload);
}

/** `symbol`'s last trade price in a quotes answer. @param {unknown} payload @param {string} symbol @returns {number | null} */
export function lastPrice(payload, symbol) {
  for (const leaf of leaves(payload)) {
    if (/^last_?(trade_?)?price$/i.test(leaf.key) && leaf.parent.symbol === symbol && Number(leaf.value) > 0) return Number(leaf.value);
  }
  return null;
}

/** The account numbers in an accounts answer. @param {unknown} payload @returns {string[]} */
export function accountNumbers(payload) {
  const out = new Set();
  for (const leaf of leaves(payload)) if (ACCOUNT_KEY.test(leaf.key) && (typeof leaf.value === "string" || typeof leaf.value === "number")) out.add(String(leaf.value));
  return /** @type {string[]} */ ([...out]);
}

/**
 * A check run, over a connected MCP client whose fetch is guarded.
 * @param {{
 *   client: import("@modelcontextprotocol/sdk/client/index.js").Client;
 *   guard: import("./guard.js").Guard;
 *   now: () => Date;
 *   log: (line: string) => void;
 * }} deps
 */
export async function runCheck({ client, guard, now, log }) {
  guard.resetTools();
  /** @type {import("./guard.js").Tool[]} */
  const tools = [];
  /** @type {string | undefined} */
  let cursor;
  do {
    const page = await client.listTools(cursor ? { cursor } : undefined);
    tools.push(.../** @type {any[]} */ (page.tools));
    cursor = page.nextCursor;
  } while (cursor);

  const allowlist = new Set(guard.allowlist());
  const verdicts = tools.map((tool) => {
    const v = guard.verdict(tool.name);
    return { name: tool.name, readOnly: tool.annotations?.readOnlyHint === true, orderTool: isOrderTool(tool), onAllowlist: allowlist.has(tool.name), allowed: v.allowed, ...(v.allowed ? {} : { reason: v.reason }) };
  });
  const mapping = mapTools(tools, guard.verdict);
  const byName = new Map(tools.map((t) => [t.name, t]));

  /** @type {any[]} */
  const calls = [];
  /**
   * Calls `toolName` for `purpose` with arguments filled from `values`.
   * @param {string} purpose
   * @param {string | undefined} toolName
   * @param {Record<string, unknown>} values
   */
  async function call(purpose, toolName, values) {
    if (!toolName) {
      calls.push({ purpose, skipped: "no allowed tool matches" });
      return null;
    }
    const filled = fillArgs(byName.get(toolName)?.inputSchema, values);
    if ("skipped" in filled) {
      calls.push({ purpose, tool: toolName, skipped: filled.skipped });
      return null;
    }
    const entry = { purpose, tool: toolName, arguments: filled.args, startedAt: now().toISOString() };
    calls.push(entry);
    log(`${purpose}: ${toolName} ${JSON.stringify(filled.args)}`);
    try {
      const result = await client.callTool({ name: toolName, arguments: filled.args });
      const answeredAt = now();
      Object.assign(entry, { answeredAt: answeredAt.toISOString(), isError: result.isError === true, result });
      return { payload: payloadOf(result), answeredAt, isError: result.isError === true };
    } catch (err) {
      Object.assign(entry, { error: err instanceof Error ? err.message : String(err) });
      return null;
    }
  }

  const symbolProperty = propertiesOf(byName.get(mapping.quotes ?? "")?.inputSchema).find((p) => p.role === "symbol");
  /** @type {any[]} */
  const quotes = [];
  /** @type {number | null} */
  let underlyingPrice = null;
  for (const symbols of symbolProperty?.list ? [QUOTE_SYMBOLS] : QUOTE_SYMBOLS.map((s) => [s])) {
    const answer = await call("quotes", mapping.quotes, { symbol: symbols });
    if (!answer) continue;
    quotes.push({ symbols, timestamps: quoteTimestamps(answer.payload, answer.answeredAt) });
    underlyingPrice ??= lastPrice(answer.payload, CHAIN_SYMBOL);
  }

  const historyProperties = propertiesOf(byName.get(mapping.historicals ?? "")?.inputSchema);
  const intervalProperty = historyProperties.find((p) => p.role === "interval");
  const boundsProperty = historyProperties.find((p) => p.role === "bounds");
  const spans = historyProperties.find((p) => p.role === "span")?.enum;
  const intervals = intervalProperty?.enum ?? [undefined];
  const bounds = boundsProperty?.enum ?? (boundsProperty && boundsProperty.schema?.type === "boolean" ? [false, true] : [undefined]);
  // Every interval at the server's default bounds, then every bounds at one intraday interval:
  // which intervals exist, and which Market Sessions each bounds covers, without asking for
  // every pair.
  const intraday = intervals.find((i) => /^5\s*min/i.test(String(i))) ?? intervals.find((i) => /min|hour/i.test(String(i))) ?? intervals[0];
  const asks = [
    ...intervals.map((interval) => ({ interval, bound: undefined })),
    ...(bounds.length > 1 || bounds[0] !== undefined ? bounds.map((bound) => ({ interval: intraday, bound })) : []),
  ];
  /** @type {any[]} */
  const historicals = [];
  for (const { interval, bound } of asks) {
    const answer = await call("historicals", mapping.historicals, { symbol: CHAIN_SYMBOL, interval, span: spanFor(interval, spans), bounds: bound, startTime: startFor(interval, now(), bound !== undefined && bound !== "regular") });
    if (answer) historicals.push({ interval: interval ?? null, bounds: bound ?? null, isError: answer.isError, ...barSessions(answer.payload) });
    if (!mapping.historicals) break;
  }

  const today = etClock(now()).date;
  /**
   * The nearest expiry, and whether greeks came in each answer: null where that call wasn't made.
   * @type {{ nearestExpiry: string | null; greeksInChain: boolean | null; greeksInInstruments: boolean | null; greeksInOptionQuote: boolean | null; greeksInQuote: boolean | null }}
   */
  const options = { nearestExpiry: null, greeksInChain: null, greeksInInstruments: null, greeksInOptionQuote: null, greeksInQuote: null };
  const chain = await call("optionChain", mapping.optionChain, { symbol: CHAIN_SYMBOL });
  let option = { occ: /** @type {string | undefined} */ (undefined), id: /** @type {string | undefined} */ (undefined) };
  if (chain) {
    options.nearestExpiry = nearestExpiry(chain.payload, today);
    options.greeksInChain = hasGreeks(chain.payload);
    option = firstOption(chain.payload);
  }
  if (mapping.optionInstruments && mapping.optionInstruments !== mapping.optionChain) {
    const instruments = await call("optionInstruments", mapping.optionInstruments, { symbol: CHAIN_SYMBOL, expiration: options.nearestExpiry ?? undefined, optionType: "call" });
    if (instruments) {
      options.greeksInInstruments = hasGreeks(instruments.payload);
      const found = nearestTheMoney(instruments.payload, underlyingPrice);
      option = { occ: option.occ ?? found.occ, id: found.id ?? option.id };
    }
  }
  if (mapping.optionQuote && option.id) {
    const answer = await call("optionQuote", mapping.optionQuote, { optionId: option.id, symbol: option.occ ?? CHAIN_SYMBOL });
    if (answer) options.greeksInOptionQuote = hasGreeks(answer.payload);
  }
  if (mapping.quotes && option.occ) {
    const answer = await call("optionQuoteByQuoteTool", mapping.quotes, { symbol: option.occ });
    if (answer) options.greeksInQuote = !answer.isError && hasGreeks(answer.payload);
  }

  const accounts = await call("accounts", mapping.accounts, {});
  const numbers = accounts ? accountNumbers(accounts.payload) : [];
  // Every account, not just the first: the MCP account and the user's others may differ in shape.
  for (const accountNumber of numbers.length ? numbers.slice(0, 10) : [undefined]) {
    await call("balances", mapping.balances, { accountNumber });
    await call("positions", mapping.positions, { accountNumber });
  }

  return {
    tools,
    guard: verdicts,
    mapping,
    calls,
    analysis: { quotes, historicals, options, accounts: { found: numbers.length } },
  };
}

