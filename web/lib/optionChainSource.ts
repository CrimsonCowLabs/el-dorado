/**
 * How the web app names where an option chain came from (#189), and the Options Levels worked out
 * from one (#192): a Plugin's Market Data Source by its id (`plugin:tastytrade` as "tastytrade"),
 * a free fallback by its name (Nasdaq, Yahoo), and whether its prices lag the market.
 */

const FALLBACK_SOURCE_NAMES: Record<string, string> = { nasdaq: "Nasdaq", yahoo: "Yahoo" };

/** A chain's source as the app names it: a Plugin's id, or a free fallback's name. */
export function optionChainSourceName(source: string): string {
  if (source.startsWith("plugin:")) return source.slice("plugin:".length);
  return FALLBACK_SOURCE_NAMES[source] ?? source;
}

/** "DELAYED" or "REAL-TIME", and the hover text that says what it means. Only `delayed: false` is real-time. */
export function delayedLabel(delayed: boolean | undefined): { text: "DELAYED" | "REAL-TIME"; title: string; delayed: boolean } {
  return delayed === false
    ? { text: "REAL-TIME", title: "Prices are real-time.", delayed: false }
    : { text: "DELAYED", title: "Prices may lag the market.", delayed: true };
}
