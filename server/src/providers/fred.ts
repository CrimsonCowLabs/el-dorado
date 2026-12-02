// FRED (Federal Reserve Economic Data) publishes a public CSV endpoint with
// no API key required — used here for Treasury yields and VIX close.

import { cached } from "../cache.js";

export type SeriesPoint = { date: string; value: number };

const FETCH_TIMEOUT_MS = Number(process.env.PROVIDER_FETCH_TIMEOUT_MS) || 9000;

export async function series(seriesId: string, lastN = 260): Promise<SeriesPoint[]> {
  const res = await fetch(`https://fred.stlouisfed.org/graph/fredgraph.csv?id=${seriesId}`, {
    signal: AbortSignal.timeout(FETCH_TIMEOUT_MS),
  });
  if (!res.ok) throw new Error(`fred ${res.status} for ${seriesId}`);
  const text = await res.text();
  const lines = text.trim().split("\n").slice(1); // drop header row
  const points: SeriesPoint[] = [];
  for (const line of lines) {
    const [date, raw] = line.split(",");
    const value = Number(raw);
    if (!date || !isFinite(value)) continue;
    points.push({ date, value });
  }
  return points.slice(-lastN);
}

export async function latest(seriesId: string): Promise<SeriesPoint | null> {
  const points = await series(seriesId, 5);
  return points.length > 0 ? points[points.length - 1] : null;
}

// Multi-hour TTL: the 3-month T-bill yield barely moves intraday, so there's
// no need to refetch it on every option-chain request that wants a
// risk-free rate for Black-Scholes delta.
const RISK_FREE_RATE_TTL_MS = 4 * 3_600_000;

/**
 * Risk-free rate for option pricing, as a decimal fraction (e.g. 0.0525 for
 * 5.25%), derived from the 3-month Treasury yield (DGS3MO, which FRED
 * reports as a percentage). `null` if FRED has no data.
 */
export async function riskFreeRate(): Promise<number | null> {
  return cached("fred:risk-free-rate", RISK_FREE_RATE_TTL_MS, async () => {
    const point = await latest("DGS3MO");
    return point ? point.value / 100 : null;
  });
}
