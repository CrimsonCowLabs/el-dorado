// The Options Levels' math (#192, ADR-0029): max pain and the implied move for one expiry's
// option chain. Pure, so the Chart Overlay that draws them (chartOverlays/builtins.ts) and later
// levels (gamma exposure, walls) and the after-close snapshot can share it.
//
// Missing data is never guessed. A contract whose open interest isn't known counts as none open
// for max pain, and max pain is unavailable (null) when no contract has any. A side with no bid or
// no ask has no mid, and the implied move is taken only at a strike where both the call and the
// put have one. Open interest by strike (#194) leaves a side null where it isn't known.

/** One contract, as much of a chain row as these need. */
export type LevelsRow = {
  strike: number | null;
  bid?: number | null;
  ask?: number | null;
  openInterest?: number | null;
};

/** One expiry's chain, as much of it as these need. */
export type LevelsChain = {
  underlyingPrice: number | null;
  calls: readonly LevelsRow[];
  puts: readonly LevelsRow[];
};

const finite = (v: unknown): v is number => typeof v === "number" && Number.isFinite(v);

/** A row's open interest, or 0 when it isn't known (or isn't a count). */
const openInterest = (row: LevelsRow): number => (finite(row.openInterest) && row.openInterest > 0 ? row.openInterest : 0);

const priced = (rows: readonly LevelsRow[]) => rows.filter((r): r is LevelsRow & { strike: number } => finite(r.strike));

/**
 * The strike where option holders' total payout at expiry is least, if the underlying settled
 * there: every call's open interest times what it is in the money (settle − strike) plus every
 * put's (strike − settle), tried at each strike either side lists. A tie goes to the lower strike.
 * Null when no contract has open interest, so the level is unavailable rather than made up.
 */
export function maxPain(chain: LevelsChain): { strike: number; payout: number } | null {
  const calls = priced(chain.calls);
  const puts = priced(chain.puts);
  if (![...calls, ...puts].some((r) => openInterest(r) > 0)) return null;
  const strikes = [...new Set([...calls, ...puts].map((r) => r.strike))].sort((a, b) => a - b);
  let best: { strike: number; payout: number } | null = null;
  for (const settle of strikes) {
    let payout = 0;
    for (const c of calls) if (c.strike < settle) payout += openInterest(c) * (settle - c.strike);
    for (const p of puts) if (p.strike > settle) payout += openInterest(p) * (p.strike - settle);
    if (best === null || payout < best.payout) best = { strike: settle, payout };
  }
  return best;
}

/** Halfway between a contract's bid and ask, or null without both (or with an ask of 0 or under the bid). */
export function mid(row: LevelsRow | undefined): number | null {
  if (!row || !finite(row.bid) || !finite(row.ask)) return null;
  if (row.bid < 0 || row.ask <= 0 || row.ask < row.bid) return null;
  return (row.bid + row.ask) / 2;
}

/**
 * The implied move: the mid of the at-the-money straddle, its call's mid plus its put's. The
 * at-the-money strike is the one nearest the underlying price (the lower of two as near) among
 * those whose call and put both have a mid; without an underlying price, the one where the call
 * and put are nearest in price. Null when no strike has both.
 */
export function impliedMove(chain: LevelsChain): { strike: number; callMid: number; putMid: number; move: number } | null {
  const puts = new Map(priced(chain.puts).map((p) => [p.strike, p]));
  const pairs = priced(chain.calls)
    .map((c) => ({ strike: c.strike, callMid: mid(c), putMid: mid(puts.get(c.strike)) }))
    .filter((p): p is { strike: number; callMid: number; putMid: number } => p.callMid !== null && p.putMid !== null)
    .sort((a, b) => a.strike - b.strike);
  const price = chain.underlyingPrice;
  const distance = finite(price) && price > 0 ? (p: (typeof pairs)[number]) => Math.abs(p.strike - price) : (p: (typeof pairs)[number]) => Math.abs(p.callMid - p.putMid);
  let best: (typeof pairs)[number] | null = null;
  for (const p of pairs) if (best === null || distance(p) < distance(best)) best = p;
  return best && { ...best, move: best.callMid + best.putMid };
}

/**
 * Each strike's open interest (#194), calls and puts apart, lowest strike first: the sum of the
 * contracts on that side at that strike whose open interest is known, or null where none is (the
 * source gave none, or lists no contract on that side), never a guess. A strike with neither is
 * left out. `unknown` counts the contracts whose open interest isn't known.
 */
export function openInterestByStrike(chain: LevelsChain): { strikes: Array<{ strike: number; calls: number | null; puts: number | null }>; unknown: number } {
  const byStrike = new Map<number, { strike: number; calls: number | null; puts: number | null }>();
  let unknown = 0;
  const add = (rows: readonly LevelsRow[], side: "calls" | "puts") => {
    for (const r of priced(rows)) {
      if (!finite(r.openInterest) || r.openInterest < 0) {
        unknown++;
        continue;
      }
      const at = byStrike.get(r.strike) ?? { strike: r.strike, calls: null, puts: null };
      at[side] = (at[side] ?? 0) + r.openInterest;
      byStrike.set(r.strike, at);
    }
  };
  add(chain.calls, "calls");
  add(chain.puts, "puts");
  return { strikes: [...byStrike.values()].sort((a, b) => a.strike - b.strike), unknown };
}
