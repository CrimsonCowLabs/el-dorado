// @ts-check
// Finding Robinhood's tools for the check script (#121). Their names aren't known until the
// first `tools/list` (#122), so each thing a run records (a quote, historical prices, an option
// chain, accounts...) is matched to a tool by words in its name and description, and its
// arguments are filled from its input schema by property name. Only tools the guard allows are
// ever matched; the guard checks every call again on its own.

/**
 * What a run records, each with the words that pick its tool. `name` words score 2, the same
 * words in the description score 1, and `not` words in the name rule a tool out.
 * @type {readonly { purpose: Purpose; name: RegExp; not?: RegExp }[]}
 */
export const PURPOSES = [
  { purpose: "quotes", name: /quote|market_?data|price/i, not: /option|histor|candle|bar|chart|crypto|index|book/i },
  { purpose: "historicals", name: /histor|candle|bars?\b|chart|price_?history|ohlc/i, not: /option/i },
  { purpose: "optionChain", name: /chain|expiration/i },
  { purpose: "optionInstruments", name: /option.*(instrument|contract|strike|list)|(instrument|contract)s?.*option/i, not: /quote|market_?data|chain/i },
  { purpose: "optionQuote", name: /option.*(quote|market_?data|greek)|(quote|greek).*option/i },
  { purpose: "accounts", name: /account/i, not: /balance|portfolio|position|holding/i },
  { purpose: "balances", name: /balance|portfolio|buying_?power/i, not: /position|holding/i },
  { purpose: "positions", name: /position|holding/i, not: /option|crypto/i },
];
/** @typedef {"quotes" | "historicals" | "optionChain" | "optionInstruments" | "optionQuote" | "accounts" | "balances" | "positions"} Purpose */

/**
 * The best tool for each purpose among `tools` the guard allows.
 * @param {import("./guard.js").Tool[]} tools
 * @param {(name: string) => { allowed: boolean }} allowed
 * @returns {Partial<Record<Purpose, string>>}
 */
export function mapTools(tools, allowed) {
  /** @type {Partial<Record<Purpose, string>>} */
  const mapping = {};
  for (const { purpose, name, not } of PURPOSES) {
    let best = { score: 0, tool: /** @type {string | undefined} */ (undefined) };
    for (const tool of tools) {
      if (!allowed(tool.name).allowed) continue;
      if (not?.test(tool.name)) continue;
      const score = (name.test(tool.name) ? 2 : 0) + (name.test(tool.description ?? "") ? 1 : 0);
      if (score > best.score) best = { score, tool: tool.name };
    }
    if (best.tool) mapping[purpose] = best.tool;
  }
  return mapping;
}

/**
 * A suggested allowlist: the read-only tools the heuristics would use, never an order tool. A
 * maintainer reviews it and saves it as the allowlist.
 * @param {import("./guard.js").Tool[]} tools
 * @param {(tool: import("./guard.js").Tool) => boolean} isOrderTool
 */
export function suggestAllowlist(tools, isOrderTool) {
  const usable = tools.filter((t) => t.annotations?.readOnlyHint === true && t.annotations?.destructiveHint !== true && !isOrderTool(t));
  const mapping = mapTools(usable, () => ({ allowed: true }));
  return { tools: [...new Set(Object.values(mapping))].sort(), mapping };
}

/** Each property's role, by its name. */
const ROLES = /** @type {const} */ ([
  ["accountNumber", /account/i],
  ["startTime", /^(start|from|begin)/i],
  ["optionId", /option.*(id|symbol)|instrument|contract|occ/i],
  ["expiration", /expir/i],
  ["optionType", /^type$|option_?type|call_?put|right/i],
  ["interval", /interval|granularity|resolution|timeframe|frequency/i],
  ["span", /span|range|period|lookback|duration/i],
  ["bounds", /bounds|session|extended|hours/i],
  ["symbol", /symbol|ticker|underlying/i],
]);
/** @typedef {typeof ROLES[number][0]} Role */

/** A property's types, from `type` or `anyOf`. @param {any} schema @returns {string[]} */
function typesOf(schema) {
  if (!schema || typeof schema !== "object") return [];
  if (Array.isArray(schema.type)) return schema.type;
  if (typeof schema.type === "string") return [schema.type];
  return [...(schema.anyOf ?? []), ...(schema.oneOf ?? [])].flatMap(typesOf);
}

/** A property's enum values, if it lists them. @param {any} schema @returns {unknown[] | undefined} */
export function enumOf(schema) {
  if (!schema || typeof schema !== "object") return undefined;
  if (Array.isArray(schema.enum)) return schema.enum;
  if (schema.items) return enumOf(schema.items);
  const nested = [...(schema.anyOf ?? []), ...(schema.oneOf ?? [])].map(enumOf).filter(Boolean);
  return nested.length ? nested.flat() : undefined;
}

/**
 * The values a property takes when its description lists them instead of an enum:
 * every comma-separated list after a colon ("Intraday: 15second, minute. Interday: day, week"),
 * else the quoted ones ("One of 'regular', 'extended'"). Lists come first: Robinhood's interval
 * description also quotes a name it doesn't take ("not '1minute'").
 * @param {unknown} description
 * @returns {string[] | undefined}
 */
export function valuesInDescription(description) {
  if (typeof description !== "string") return undefined;
  const listed = [...description.matchAll(/:\s*(\w+(?:,\s*\w+)+)/g)].flatMap((m) => m[1].split(/,\s*/));
  if (listed.length >= 2) return [...new Set(listed)];
  const quoted = [...description.matchAll(/'([\w-]+)'/g)].map((m) => m[1]);
  return quoted.length >= 2 ? [...new Set(quoted)] : undefined;
}

/**
 * A tool's input properties, each with its role (by name), whether it is required, whether it
 * takes a list, and its enum.
 * @param {any} inputSchema
 */
export function propertiesOf(inputSchema) {
  const properties = inputSchema?.properties ?? {};
  const required = new Set(inputSchema?.required ?? []);
  return Object.entries(properties).map(([name, schema]) => {
    const role = ROLES.find(([, pattern]) => pattern.test(name))?.[0];
    return { name, role, required: required.has(name), list: typesOf(schema).includes("array"), enum: enumOf(schema) ?? valuesInDescription(schema?.description), schema };
  });
}

/**
 * Arguments for a tool from the values a run has for each role. A required property the run
 * has no value for leaves the call out, with the reason.
 * @param {any} inputSchema
 * @param {Partial<Record<Role, unknown>>} values
 * @returns {{ args: Record<string, unknown> } | { skipped: string }}
 */
export function fillArgs(inputSchema, values) {
  /** @type {Record<string, unknown>} */
  const args = {};
  for (const property of propertiesOf(inputSchema)) {
    let value = property.role ? values[property.role] : undefined;
    if (value === undefined) {
      if (property.required) return { skipped: `can't fill the required "${property.name}"` };
      continue;
    }
    if (property.list && !Array.isArray(value)) value = [value];
    if (!property.list && Array.isArray(value)) value = value[0];
    args[property.name] = value;
  }
  return { args };
}

/** Which span to ask for with an interval, longest that suits it first. */
const SPANS_FOR = [
  { interval: /sec|^1?m(in)?$|^1minute/i, spans: ["day", "1d", "week"] },
  { interval: /min|^\d+m$/i, spans: ["week", "5d", "day", "1w"] },
  { interval: /hour|^\d+h$/i, spans: ["month", "1mo", "week"] },
  { interval: /day|^1d$/i, spans: ["year", "1y", "3month", "month"] },
  { interval: /week|^1w$/i, spans: ["5year", "5y", "year"] },
];

/**
 * A span to ask for with `interval`, from the span property's enum.
 * @param {unknown} interval
 * @param {unknown[] | undefined} spans
 */
export function spanFor(interval, spans) {
  if (!spans?.length) return undefined;
  const choices = SPANS_FOR.find((s) => s.interval.test(String(interval)))?.spans ?? [];
  return choices.find((c) => spans.includes(c)) ?? spans[spans.length - 1];
}

/**
 * Where to start a range of bars at `interval` so it stays well under Robinhood's 5,000-bar cap
 * (get_equity_historicals' description: about 2 weeks of minute bars, 19 years of day bars,
 * counted on weekdays inside the bounds). Without an interval, a week. Bounds wider than the
 * regular session (`allHours`) count up to about five times as many hours, so their range is a
 * fifth as long.
 * @param {unknown} interval
 * @param {Date} now
 * @param {boolean} [allHours]
 */
export function startFor(interval, now, allHours = false) {
  const days = (/** @type {number} */ n) => new Date(now.getTime() - (allHours ? n / 5 : n) * 86_400_000).toISOString().replace(/\.\d{3}Z$/, "Z");
  const name = String(interval ?? "");
  if (!interval) return days(7);
  if (/sec/i.test(name)) return days(3);
  if (/^1?minute$|^1m$/i.test(name)) return days(7);
  if (/min/i.test(name)) return days(30);
  if (/hour/i.test(name)) return days(365);
  if (/^1?day$/i.test(name)) return days(5 * 365);
  if (/^1?week$/i.test(name)) return days(20 * 365);
  return "1980-01-01T00:00:00Z";
}
