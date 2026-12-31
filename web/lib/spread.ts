// Spread Charts (#210): an expression of symbols and numbers typed into the chart's symbol
// search (`AAPL/SPY`, `2*AAPL-GOOG`), read and normalized by the server (GET /api/spread,
// server/src/spreads.ts) before the chart shows it.

/** What the server read a chart's typed symbol as: the plain symbol, or a Spread's expression. */
export type ChartSymbol = { symbol: string; spread: { expression: string; symbols: string[] } | null };

/** Whether typed text may be an expression rather than a ticker: it has an operator, a bracket
 * or a space. (`-` is in tickers too, BRK-B, so the server says which it is.) */
export function mayBeSpread(text: string): boolean {
  return /[+\-*/()\s]/.test(text.trim());
}

/** Whether typed text can only be an expression, never a ticker: the symbol search has nothing
 * to look up for it. */
export function onlySpread(text: string): boolean {
  return /[+*/()\s]/.test(text.trim());
}

/** The server's reading of typed text (#210); throws with its message for an expression it
 * can't read. */
export async function readChartSymbol(text: string): Promise<ChartSymbol> {
  const res = await fetch(`/api/spread?expression=${encodeURIComponent(text.trim())}`);
  const body = (await res.json().catch(() => ({}))) as Partial<ChartSymbol> & { error?: string };
  if (!res.ok || typeof body.symbol !== "string") throw new Error(body.error ?? `HTTP ${res.status}`);
  return { symbol: body.symbol, spread: body.spread ?? null };
}
