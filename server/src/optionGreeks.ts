// Pure Black-Scholes delta, gamma + implied-volatility math, plus the single place
// that annotates an option chain with a `delta` field. No network/IO here —
// everything is a deterministic function of its inputs, which is what makes
// this unit-testable without mocking providers and safe to call on every
// `/options/:symbol` request without extra I/O cost.
//
// This is foundation for later tickets (a credit-spread scanner and a
// position-management engine) that need delta per contract.

import type { NasdaqChain, NasdaqOptionRow } from "./providers/nasdaq.js";

export type OptionType = "call" | "put";

// ---- standard normal cdf/pdf ----

// Abramowitz & Stegun 7.1.26 rational approximation to erf, accurate to
// ~1.5e-7 — plenty for implied-vol/delta purposes (option prices themselves
// are only known to a cent or two).
function erf(x: number): number {
  const sign = x < 0 ? -1 : 1;
  const ax = Math.abs(x);
  const a1 = 0.254829592;
  const a2 = -0.284496736;
  const a3 = 1.421413741;
  const a4 = -1.453152027;
  const a5 = 1.061405429;
  const p = 0.3275911;
  const t = 1 / (1 + p * ax);
  const y = 1 - (((((a5 * t + a4) * t) + a3) * t + a2) * t + a1) * t * Math.exp(-ax * ax);
  return sign * y;
}

function normCdf(x: number): number {
  return 0.5 * (1 + erf(x / Math.SQRT2));
}

function normPdf(x: number): number {
  return Math.exp(-(x * x) / 2) / Math.sqrt(2 * Math.PI);
}

// ---- inputs shared by delta/price/vega ----

type BsInputs = {
  spot: number;
  strike: number;
  yearsToExpiry: number;
  riskFreeRate: number;
  volatility: number;
  optionType: OptionType;
};

function isValidBsInputs(p: BsInputs): boolean {
  return (
    isFinite(p.spot) &&
    p.spot > 0 &&
    isFinite(p.strike) &&
    p.strike > 0 &&
    isFinite(p.yearsToExpiry) &&
    p.yearsToExpiry > 0 &&
    isFinite(p.riskFreeRate) &&
    isFinite(p.volatility) &&
    p.volatility > 0
  );
}

function d1d2(p: BsInputs): { d1: number; d2: number } {
  const sqrtT = Math.sqrt(p.yearsToExpiry);
  const d1 =
    (Math.log(p.spot / p.strike) + (p.riskFreeRate + 0.5 * p.volatility * p.volatility) * p.yearsToExpiry) /
    (p.volatility * sqrtT);
  const d2 = d1 - p.volatility * sqrtT;
  return { d1, d2 };
}

/** Black-Scholes delta. Call delta in [0,1], put delta in [-1,0]. `null` for degenerate/invalid inputs. */
export function blackScholesDelta(p: BsInputs): number | null {
  if (!isValidBsInputs(p)) return null;
  const { d1 } = d1d2(p);
  return p.optionType === "call" ? normCdf(d1) : normCdf(d1) - 1;
}

/**
 * Black-Scholes gamma, the change in delta per $1 move in the underlying, per share: the same for a
 * call and a put. `null` for degenerate/invalid inputs. The Options Levels' gamma exposure (#193)
 * uses it for a contract whose source served no gamma.
 */
export function blackScholesGamma(p: BsInputs): number | null {
  if (!isValidBsInputs(p)) return null;
  const { d1 } = d1d2(p);
  return normPdf(d1) / (p.spot * p.volatility * Math.sqrt(p.yearsToExpiry));
}

/** Black-Scholes theoretical price. `null` for degenerate/invalid inputs. */
export function blackScholesPrice(p: BsInputs): number | null {
  if (!isValidBsInputs(p)) return null;
  const { d1, d2 } = d1d2(p);
  const discK = p.strike * Math.exp(-p.riskFreeRate * p.yearsToExpiry);
  if (p.optionType === "call") {
    return p.spot * normCdf(d1) - discK * normCdf(d2);
  }
  return discK * normCdf(-d2) - p.spot * normCdf(-d1);
}

/** Black-Scholes vega (sensitivity of price to volatility) — same formula for calls and puts. */
function blackScholesVega(p: BsInputs): number {
  const { d1 } = d1d2(p);
  return p.spot * Math.sqrt(p.yearsToExpiry) * normPdf(d1);
}

// ---- implied volatility solver ----

type IvInputs = {
  price: number;
  spot: number;
  strike: number;
  yearsToExpiry: number;
  riskFreeRate: number;
  optionType: OptionType;
};

const IV_MIN = 0.01; // 1%
const IV_MAX = 5.0; // 500%
const NEWTON_MAX_ITER = 50;
const NEWTON_TOL = 1e-8;
const BISECTION_MAX_ITER = 100;
const BISECTION_TOL = 1e-8;

function priceAt(iv: IvInputs, volatility: number): number | null {
  return blackScholesPrice({
    spot: iv.spot,
    strike: iv.strike,
    yearsToExpiry: iv.yearsToExpiry,
    riskFreeRate: iv.riskFreeRate,
    volatility,
    optionType: iv.optionType,
  });
}

function bisectImpliedVolatility(iv: IvInputs): number | null {
  let lo = IV_MIN;
  let hi = IV_MAX;
  let fLo = priceAt(iv, lo);
  let fHi = priceAt(iv, hi);
  if (fLo === null || fHi === null) return null;
  fLo -= iv.price;
  fHi -= iv.price;
  // Price must be bracketed by the prices at the vol bounds, else no
  // volatility in range reproduces this price (e.g. price above the
  // max-possible price for a call, or below intrinsic value).
  if ((fLo > 0 && fHi > 0) || (fLo < 0 && fHi < 0)) return null;

  for (let i = 0; i < BISECTION_MAX_ITER; i++) {
    const mid = (lo + hi) / 2;
    const priceMid = priceAt(iv, mid);
    if (priceMid === null) return null;
    const fMid = priceMid - iv.price;
    if (Math.abs(fMid) < BISECTION_TOL || hi - lo < BISECTION_TOL) return mid;
    if ((fMid > 0 && fLo > 0) || (fMid < 0 && fLo < 0)) {
      lo = mid;
      fLo = fMid;
    } else {
      hi = mid;
    }
  }
  return (lo + hi) / 2;
}

/**
 * Solves for implied volatility given an option's market price, via
 * Newton-Raphson (using vega), falling back to bisection if Newton-Raphson
 * fails to converge or inputs are degenerate. Bounded to [1%, 500%].
 * Returns `null` rather than throwing when it can't converge.
 */
export function solveImpliedVolatility(iv: IvInputs): number | null {
  if (
    !isFinite(iv.price) ||
    iv.price <= 0 ||
    !isFinite(iv.spot) ||
    iv.spot <= 0 ||
    !isFinite(iv.strike) ||
    iv.strike <= 0 ||
    !isFinite(iv.yearsToExpiry) ||
    iv.yearsToExpiry <= 0 ||
    !isFinite(iv.riskFreeRate)
  ) {
    return null;
  }

  let sigma = 0.3; // reasonable starting guess
  let converged = false;
  for (let i = 0; i < NEWTON_MAX_ITER; i++) {
    const price = priceAt(iv, sigma);
    if (price === null) break;
    const diff = price - iv.price;
    if (Math.abs(diff) < NEWTON_TOL) {
      converged = true;
      break;
    }
    const vega = blackScholesVega({
      spot: iv.spot,
      strike: iv.strike,
      yearsToExpiry: iv.yearsToExpiry,
      riskFreeRate: iv.riskFreeRate,
      volatility: sigma,
      optionType: iv.optionType,
    });
    if (!isFinite(vega) || vega < 1e-8) break; // vega too flat to trust the step
    const next = sigma - diff / vega;
    if (!isFinite(next) || next <= IV_MIN || next >= IV_MAX) break; // stepped out of range, bail to bisection
    sigma = next;
  }

  if (converged && sigma >= IV_MIN && sigma <= IV_MAX) return sigma;
  return bisectImpliedVolatility(iv);
}

// ---- chain annotation ----

const YEAR_MS = 365 * 86_400_000;

function yearsToExpiry(selectedDate: string | null, asOf: Date): number | null {
  if (!selectedDate) return null;
  const expiry = new Date(`${selectedDate}T00:00:00Z`);
  if (isNaN(expiry.getTime())) return null;
  return (expiry.getTime() - asOf.getTime()) / YEAR_MS;
}

/** Mid of bid/ask when both present, else lastPrice. `null` if none are usable. */
export function midOrLastPrice(row: { bid: number | null; ask: number | null; lastPrice: number | null }): number | null {
  if (row.bid !== null && row.ask !== null && row.bid > 0 && row.ask > 0) {
    return (row.bid + row.ask) / 2;
  }
  if (row.lastPrice !== null && row.lastPrice > 0) return row.lastPrice;
  return null;
}

function annotateRow<T extends NasdaqOptionRow & { impliedVolatility?: number | null }>(
  row: T,
  optionType: OptionType,
  underlyingPrice: number | null,
  years: number | null,
  riskFreeRate: number
): T {
  // A delta the source supplied (a plugin's Market Data Source, eodgooch/OpenTerminal#194) is kept.
  // The built-in sources' rows always arrive with no delta (annotation runs on
  // the selected expiry after the cache, never on an annotated chain), so
  // theirs is still worked out here on every request.
  if (typeof row.delta === "number" && Number.isFinite(row.delta)) return row;
  if (row.strike === null || underlyingPrice === null || years === null || years <= 0) {
    return { ...row, delta: null };
  }

  let volatility = typeof row.impliedVolatility === "number" && row.impliedVolatility > 0 ? row.impliedVolatility : null;
  if (volatility === null) {
    const price = midOrLastPrice(row);
    if (price === null) return { ...row, delta: null };
    volatility = solveImpliedVolatility({
      price,
      spot: underlyingPrice,
      strike: row.strike,
      yearsToExpiry: years,
      riskFreeRate,
      optionType,
    });
    if (volatility === null) return { ...row, delta: null };
  }

  const delta = blackScholesDelta({
    spot: underlyingPrice,
    strike: row.strike,
    yearsToExpiry: years,
    riskFreeRate,
    volatility,
    optionType,
  });
  return { ...row, delta };
}

/**
 * Annotates every call/put row in `chain` with `delta`, computed locally via
 * Black-Scholes. Uses each row's own `impliedVolatility` when present
 * (Yahoo rows), or solves it from the row's price when absent (Nasdaq rows).
 * Pure: no network/IO. Attaches `delta: null` when inputs are missing or
 * degenerate (missing strike/underlyingPrice, non-positive time-to-expiry,
 * no usable price to solve IV from) — never throws.
 */
export function annotateChainWithDelta<C extends NasdaqChain>(chain: C, riskFreeRate: number, asOf: Date = new Date()): C {
  const years = yearsToExpiry(chain.selectedDate, asOf);
  return {
    ...chain,
    calls: chain.calls.map((row) => annotateRow(row, "call", chain.underlyingPrice, years, riskFreeRate)),
    puts: chain.puts.map((row) => annotateRow(row, "put", chain.underlyingPrice, years, riskFreeRate)),
  };
}
