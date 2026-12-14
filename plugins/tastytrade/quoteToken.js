// @ts-check
// tastytrade's API quote token (GET /api-quote-tokens, eodgooch/OpenTerminal#204): what opens a DXLink session.
// It lasts 24 hours. Its `dxlink-url` and `level` are the only signal the API gives about the
// feed: the sandbox was observed handing out level "demo" with a URL ending in /delayed, while
// the docs' production example is level "api" at /realtime (docs/research/tastytrade-api.md).
import { TastytradeError } from "./tastytradeApi.js";

/**
 * @typedef {object} QuoteToken
 * @property {string} token
 * @property {string} url The DXLink WebSocket URL to connect to.
 * @property {string} level tastytrade's entitlement level, e.g. "api" or "demo".
 * @property {boolean} delayed Whether the feed is the delayed one.
 */

/**
 * @param {import("./tastytradeApi.js").TastytradeApi} api
 * @param {import("./tastytradeApi.js").RequestOptions} [options]
 * @returns {Promise<QuoteToken>}
 */
export async function fetchQuoteToken(api, options) {
  const data = await api.get("/api-quote-tokens", options);
  const token = data?.token;
  const url = data?.["dxlink-url"];
  if (typeof token !== "string" || !token || typeof url !== "string" || !url) {
    throw new TastytradeError("failed", "tastytrade's quote-token answer had no token or DXLink URL.");
  }
  const level = typeof data.level === "string" ? data.level : "unknown";
  const delayed = /\/delayed\b/i.test(url) || /^(demo|delayed)$/i.test(level);
  return { token, url, level, delayed };
}
