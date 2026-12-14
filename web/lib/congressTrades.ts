import { compareNullableNumeric } from "./sortComparators";

export type CongressTradeSortKey = "disclosureDate" | "amountLow";

export type CongressTradeSortRow = {
  disclosureDate: string;
  amountRangeLow: number | null;
};

function compareDisclosureDate(a: CongressTradeSortRow, b: CongressTradeSortRow, dir: "asc" | "desc"): number {
  const cmp = a.disclosureDate < b.disclosureDate ? -1 : a.disclosureDate > b.disclosureDate ? 1 : 0;
  return dir === "asc" ? cmp : -cmp;
}

// Issue eodgooch/OpenTerminal#113's acceptance criteria: sorting by amount uses the disclosed
// range's *lower bound* (amountRangeLow), not the label string or the high
// end -- an unparseable House paper filing has no amountRangeLow at all (see
// db.ts's comment on congress_trades), so those rows pin to the end
// regardless of direction, via the same shared comparator watchlistSort.ts
// uses for its own missing-numeric-value columns (price/changePercent/volume).
function compareAmountLow(a: CongressTradeSortRow, b: CongressTradeSortRow, dir: "asc" | "desc"): number {
  return compareNullableNumeric(a.amountRangeLow, b.amountRangeLow, dir);
}

export function sortCongressTrades<T extends CongressTradeSortRow>(
  rows: T[],
  key: CongressTradeSortKey,
  dir: "asc" | "desc"
): T[] {
  return [...rows].sort((a, b) => (key === "disclosureDate" ? compareDisclosureDate(a, b, dir) : compareAmountLow(a, b, dir)));
}
