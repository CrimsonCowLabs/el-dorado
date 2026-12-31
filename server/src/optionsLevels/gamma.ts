// The Options Levels' gamma exposure (#193, ADR-0029): summed over the chains of several expiries
// (every one within 45 days, as chartOverlays/builtins.ts picks them), per strike. Pure, like
// levels.ts, so the Chart Overlay and the later after-close snapshot can share it.
//
// Sign convention: dealers are taken as long the calls and short the puts the public holds, so a
// call's exposure is positive and a put's negative. Units: dollars of the underlying dealers would
// trade per 1% move in it, per contract gamma × open interest × 100 shares × spot² × 0.01.
//
// Gamma is the chain's own where it serves one; otherwise it is worked out (Black-Scholes, in
// optionGreeks.ts) from the contract's implied volatility, or from a volatility solved from its
// mid or last price when the chain serves none, as the delta is. Missing data is never guessed: a
// contract with no gamma to be had, or whose open interest isn't known, adds nothing, and is
// counted so the overlay can say so.
import { blackScholesGamma, midOrLastPrice, solveImpliedVolatility, type OptionType } from "../optionGreeks.js";
import type { LevelsRow } from "./levels.js";

/** One contract, as much of a chain row as gamma exposure needs. */
export type GammaRow = LevelsRow & {
  lastPrice?: number | null;
  gamma?: number | null;
  /** A fraction (0.25 for 25%). */
  impliedVolatility?: number | null;
};

/** One expiry's chain (YYYY-MM-DD). */
export type GammaChain = { expiry: string; calls: readonly GammaRow[]; puts: readonly GammaRow[] };

/** One strike's exposure over every expiry: the calls' (≥ 0), the puts' (≤ 0) and the two summed. */
export type StrikeGamma = { strike: number; call: number; put: number; net: number };

export type GammaExposure = {
  /** Every strike some contract added to, ascending. */
  strikes: StrikeGamma[];
  /** The strike of largest call exposure; null when no call adds any. */
  callWall: { strike: number; exposure: number } | null;
  /** The strike of largest put exposure (its exposure negative); null when no put adds any. */
  putWall: { strike: number; exposure: number } | null;
  /** The price where net exposure changes sign, nearest the spot; null when it never does. */
  flip: number | null;
  /** The contracts (of the expiries not yet closed) whose gamma came from the chain or was worked
   * out, those with none to be had, and those with gamma whose open interest isn't known. */
  contracts: { fromChain: number; fromVolatility: number; noGamma: number; unknownOpenInterest: number };
};

const YEAR_MS = 365 * 86_400_000;
const SHARES_PER_CONTRACT = 100;
const finite = (v: unknown): v is number => typeof v === "number" && Number.isFinite(v);

/** 16:00 in New York on an expiry day (YYYY-MM-DD), in epoch milliseconds: 21:00 UTC in winter, 20:00 in summer. */
export function expiryClose(expiry: string): number {
  const summer = Date.parse(`${expiry}T20:00:00Z`);
  const hour = new Intl.DateTimeFormat("en-US", { timeZone: "America/New_York", hour: "numeric", hourCycle: "h23" }).format(new Date(summer));
  return Number(hour) === 16 ? summer : summer + 3_600_000;
}

/** A contract's gamma per share and where it came from, or null when there is none to be had. */
function gammaOf(row: GammaRow & { strike: number }, type: OptionType, spot: number, years: number, riskFreeRate: number): { gamma: number; served: boolean } | null {
  if (finite(row.gamma) && row.gamma >= 0) return { gamma: row.gamma, served: true };
  let volatility = finite(row.impliedVolatility) && row.impliedVolatility > 0 ? row.impliedVolatility : null;
  if (volatility === null) {
    const price = midOrLastPrice({ bid: row.bid ?? null, ask: row.ask ?? null, lastPrice: row.lastPrice ?? null });
    if (price === null) return null;
    volatility = solveImpliedVolatility({ price, spot, strike: row.strike, yearsToExpiry: years, riskFreeRate, optionType: type });
    if (volatility === null) return null;
  }
  const gamma = blackScholesGamma({ spot, strike: row.strike, yearsToExpiry: years, riskFreeRate, volatility, optionType: type });
  return gamma === null ? null : { gamma, served: false };
}

/**
 * Gamma exposure per strike, summed over `chains`, with the call wall, the put wall and the
 * zero-gamma flip. An expiry whose 16:00 New York close is not after `now` is left out. The flip
 * is where the net exposure of neighbouring strikes changes sign, placed between them in
 * proportion to their values (at a strike whose net is exactly zero, there); of several, the one
 * nearest `spot`. A wall tie goes to the lower strike.
 */
export function gammaExposure(chains: readonly GammaChain[], { spot, now, riskFreeRate }: { spot: number; now: number; riskFreeRate: number }): GammaExposure {
  const byStrike = new Map<number, StrikeGamma>();
  const contracts = { fromChain: 0, fromVolatility: 0, noGamma: 0, unknownOpenInterest: 0 };
  const dollarsPerGamma = SHARES_PER_CONTRACT * spot * spot * 0.01;
  for (const chain of chains) {
    const years = (expiryClose(chain.expiry) - now) / YEAR_MS;
    if (!(years > 0)) continue;
    const sides: Array<[readonly GammaRow[], OptionType]> = [
      [chain.calls, "call"],
      [chain.puts, "put"],
    ];
    for (const [rows, type] of sides) {
      for (const row of rows) {
        if (!finite(row.strike) || row.strike <= 0) continue;
        const g = gammaOf(row as GammaRow & { strike: number }, type, spot, years, riskFreeRate);
        if (!g) {
          contracts.noGamma++;
          continue;
        }
        if (g.served) contracts.fromChain++;
        else contracts.fromVolatility++;
        if (!finite(row.openInterest) || row.openInterest < 0) {
          contracts.unknownOpenInterest++;
          continue;
        }
        if (row.openInterest === 0) continue;
        const exposure = g.gamma * row.openInterest * dollarsPerGamma;
        const at = byStrike.get(row.strike) ?? { strike: row.strike, call: 0, put: 0, net: 0 };
        if (type === "call") at.call += exposure;
        else at.put -= exposure;
        at.net = at.call + at.put;
        byStrike.set(row.strike, at);
      }
    }
  }
  const strikes = [...byStrike.values()].sort((a, b) => a.strike - b.strike);

  let callWall: GammaExposure["callWall"] = null;
  let putWall: GammaExposure["putWall"] = null;
  for (const s of strikes) {
    if (s.call > 0 && (callWall === null || s.call > callWall.exposure)) callWall = { strike: s.strike, exposure: s.call };
    if (s.put < 0 && (putWall === null || s.put < putWall.exposure)) putWall = { strike: s.strike, exposure: s.put };
  }

  const flips: number[] = [];
  strikes.forEach((s, i) => {
    if (s.net === 0) {
      // A zero between two strikes of opposite sign is where it changes.
      const before = strikes.slice(0, i).reverse().find((x) => x.net !== 0);
      const after = strikes.slice(i + 1).find((x) => x.net !== 0);
      if (before && after && Math.sign(before.net) !== Math.sign(after.net)) flips.push(s.strike);
      return;
    }
    const next = strikes[i + 1];
    if (next && next.net !== 0 && Math.sign(next.net) !== Math.sign(s.net)) {
      flips.push(s.strike + ((next.strike - s.strike) * Math.abs(s.net)) / (Math.abs(s.net) + Math.abs(next.net)));
    }
  });
  let flip: number | null = null;
  for (const f of flips) if (flip === null || Math.abs(f - spot) < Math.abs(flip - spot)) flip = f;

  return { strikes, callWall, putWall, flip, contracts };
}
