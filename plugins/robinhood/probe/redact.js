// @ts-check
// Redacted response shapes for the research doc (#121). A check record holds Robinhood's raw
// answers, account numbers, balances and positions included, and stays under the gitignored
// `data/probe/`. This turns one into what may be copied into docs/research/robinhood-mcp.md:
// the tools Robinhood offers, verbatim; each answer as its shape only (field names and value
// types, never a value); and the run's findings. Then every account number, and every value
// read from an accounts, balances or positions answer, is cut out of whatever is left.
import { accountNumbers, leaves, payloadOf } from "./checks.js";

const REDACTED = "[redacted]";
/** Purposes whose answers hold the user's own money. */
const ACCOUNT_PURPOSES = new Set(["accounts", "balances", "positions"]);

/** A value's type, with a hint of a string's format. @param {string} value */
function stringShape(value) {
  if (/^\d{4}-\d{2}-\d{2}T/.test(value)) return "string (date-time)";
  if (/^\d{4}-\d{2}-\d{2}$/.test(value)) return "string (date)";
  if (/^-?\d+(\.\d+)?$/.test(value)) return "string (decimal)";
  if (/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(value)) return "string (uuid)";
  return "string";
}

/**
 * A value's shape: its field names and value types, an array as the shape of its first item.
 * @param {unknown} value
 * @returns {unknown}
 */
export function shapeOf(value) {
  if (value === null || value === undefined) return null;
  if (typeof value === "string") return stringShape(value);
  if (typeof value !== "object") return typeof value;
  if (Array.isArray(value)) return value.length ? [shapeOf(value[0])] : [];
  return Object.fromEntries(Object.entries(value).map(([k, v]) => [k, shapeOf(v)]));
}

/**
 * The values that must not leave the record: account numbers, and every number, or string
 * holding a digit, in an accounts, balances or positions answer. Plain words ("margin", "AAPL")
 * are no secret, and cutting them would blank them in the shapes and the tools list.
 * @param {any} record
 */
function sensitiveValues(record) {
  /** @type {Set<string>} */
  const out = new Set();
  for (const call of record.calls ?? []) {
    if (!call.result) continue;
    const payload = payloadOf(call.result);
    for (const number of accountNumbers(payload)) out.add(number);
    if (!ACCOUNT_PURPOSES.has(call.purpose)) continue;
    for (const { value } of leaves(payload)) {
      if (typeof value === "string" && /\d/.test(value)) out.add(value);
      if (typeof value === "number" && !(Number.isInteger(value) && Math.abs(value) < 1000)) out.add(String(value));
    }
  }
  return [...out].filter((v) => v.length >= 4).sort((a, b) => b.length - a.length);
}

/**
 * `value` with every sensitive value cut out, whole or inside a longer string.
 * @param {unknown} value
 * @param {string[]} sensitive
 * @returns {unknown}
 */
function sweep(value, sensitive) {
  if (typeof value === "string") {
    let out = value;
    for (const s of sensitive) out = out.split(s).join(REDACTED);
    return out;
  }
  if (typeof value === "number") return sensitive.includes(String(value)) ? REDACTED : value;
  if (Array.isArray(value)) return value.map((v) => sweep(v, sensitive));
  if (value !== null && typeof value === "object") return Object.fromEntries(Object.entries(value).map(([k, v]) => [k, sweep(v, sensitive)]));
  return value;
}

/**
 * The redacted shapes of a check record.
 * @param {any} record
 * @param {string} source the record's file, for the reader
 */
export function redactRecord(record, source) {
  const out = {
    source,
    ranAt: record.ranAt,
    server: record.server,
    guard: record.guard,
    mapping: record.mapping,
    calls: (record.calls ?? []).map((/** @type {any} */ call) => ({
      purpose: call.purpose,
      tool: call.tool,
      ...(call.arguments ? { arguments: ACCOUNT_PURPOSES.has(call.purpose) ? shapeOf(call.arguments) : call.arguments } : {}),
      ...(call.skipped ? { skipped: call.skipped } : {}),
      // An error about the user's own account keeps its words, not its numbers.
      ...(call.error ? { error: ACCOUNT_PURPOSES.has(call.purpose) ? String(call.error).replace(/\d[\d,.-]{2,}/g, REDACTED) : call.error } : {}),
      ...(call.result
        ? {
            isError: call.isError,
            contentTypes: (call.result.content ?? []).map((/** @type {any} */ c) => c?.type),
            structuredContent: call.result.structuredContent !== undefined,
            shape: shapeOf(payloadOf(call.result)),
          }
        : {}),
    })),
    analysis: record.analysis,
    // A 429's body could echo the request; only its status and headers are kept.
    rateLimits: {
      status429: (record.rateLimits?.status429 ?? []).map((/** @type {any} */ e) => ({ at: e.at, url: e.url, rpc: e.rpc, status: e.status, rateLimitHeaders: e.rateLimitHeaders })),
      headers: record.rateLimits?.headers ?? [],
    },
  };
  // The tools list is Robinhood's own, the same for everyone, and is kept verbatim.
  return { tools: record.tools, ...(/** @type {object} */ (sweep(out, sensitiveValues(record)))) };
}
