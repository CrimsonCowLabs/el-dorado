/** Numeric comparator for a sortable column that may be missing (null/undefined)
 * on some rows -- e.g. a watchlist row with no quote yet, or a congress trade
 * with no parsed amount (an unparseable House paper filing). Missing values
 * always sort to the end, regardless of direction, matching how most
 * real-world terminals/spreadsheets treat "no data" in a numeric sort. Shared
 * by watchlistSort.ts and congressTrades.ts rather than each reimplementing it. */
export function compareNullableNumeric(
  av: number | null | undefined,
  bv: number | null | undefined,
  dir: "asc" | "desc"
): number {
  const aMissing = av === null || av === undefined;
  const bMissing = bv === null || bv === undefined;

  if (aMissing && bMissing) return 0;
  if (aMissing) return 1;
  if (bMissing) return -1;

  const cmp = av - bv;
  return dir === "asc" ? cmp : -cmp;
}
