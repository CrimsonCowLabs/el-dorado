// @ts-check
// Exact decimals for tastytrade's money and quantities (#23). tastytrade sends them as JSON
// strings ("150.25") and its guidance for API clients says to read them "with a decimal type,
// never a binary float". A Decimal is a scaled integer, `units / 10^scale`, so sums and signs
// are exact. The Broker contract's fields are numbers (the Plugin API question is #24): a
// Decimal becomes one only through `toNumber`, where it enters a contract shape.

/**
 * An exact decimal, `units / 10^scale`, with no trailing zeros after the point.
 * @typedef {{ readonly units: bigint; readonly scale: number }} Decimal
 */

/**
 * A plain or scientific decimal: sign, digits with an optional point, optional exponent (of at
 * most three digits, which any number's spelling fits, so no string can ask for a huge power).
 */
const DECIMAL = /^([+-]?)(\d*)(?:\.(\d*))?(?:[eE]([+-]?\d{1,3}))?$/;

/** The most places a price is sent with: tastytrade's decimals carry no more. */
const PRICE_PLACES = 6;

/** `units / 10^scale` with its trailing zeros dropped. @param {bigint} units @param {number} scale @returns {Decimal} */
function normalize(units, scale) {
  while (scale > 0 && units % 10n === 0n) {
    units /= 10n;
    scale -= 1;
  }
  if (scale < 0) return { units: units * 10n ** BigInt(-scale), scale: 0 };
  return { units, scale };
}

/**
 * One of tastytrade's decimals as a Decimal: a string such as "100", "27.74" or "-0.5", or now
 * and then a finite number (read by its shortest spelling, the digits its JSON had). Null for
 * anything else: an empty or non-numeric string, or one too large for any contract number.
 * @param {unknown} value
 * @returns {Decimal | null}
 */
export function parseDecimal(value) {
  if (typeof value === "number") return Number.isFinite(value) ? parseDecimal(String(value)) : null;
  if (typeof value !== "string") return null;
  const match = DECIMAL.exec(value.trim());
  if (!match) return null;
  const [, sign, whole, fraction = "", exponent = "0"] = match;
  if (whole === "" && fraction === "") return null;
  const units = BigInt(`${whole}${fraction}` || "0");
  const d = normalize(sign === "-" ? -units : units, fraction.length - Number(exponent));
  return Number.isFinite(toNumber(d)) ? d : null;
}

/** Zero. */
export const ZERO = normalize(0n, 0);

/**
 * The decimal's size, made negative when `negative` says so: how tastytrade's unsigned amounts
 * take their side from an `-effect` or a `quantity-direction`.
 * @param {Decimal} a
 * @param {boolean} negative
 */
export const withSign = (a, negative) => (negative ? negate(abs(a)) : abs(a));

/** @param {Decimal} a @param {Decimal} b @returns {Decimal} */
export function plus(a, b) {
  const scale = Math.max(a.scale, b.scale);
  return normalize(a.units * 10n ** BigInt(scale - a.scale) + b.units * 10n ** BigInt(scale - b.scale), scale);
}

/** @param {Decimal} a @returns {Decimal} */
export const negate = (a) => ({ units: -a.units, scale: a.scale });

/** @param {Decimal} a @returns {Decimal} */
export const abs = (a) => (a.units < 0n ? negate(a) : a);

/** -1, 0 or 1. @param {Decimal} a */
export const sign = (a) => (a.units < 0n ? -1 : a.units > 0n ? 1 : 0);

/** The decimal written out in full, as tastytrade takes one: "0.85", "-2", "100". @param {Decimal} a */
export function toDecimalString(a) {
  const digits = (a.units < 0n ? -a.units : a.units).toString().padStart(a.scale + 1, "0");
  const point = digits.length - a.scale;
  const text = a.scale === 0 ? digits : `${digits.slice(0, point)}.${digits.slice(point)}`;
  return a.units < 0n ? `-${text}` : text;
}

/**
 * The number nearest the decimal, for a Broker contract shape: the one place a Decimal becomes
 * a binary float.
 * @param {Decimal} a
 */
export const toNumber = (a) => Number(toDecimalString(a));

/**
 * A price the core sent as a number, as an exact Decimal: the number's shortest spelling (the
 * digits it was written with, "0.85" for 0.85), rounded half away from zero to 6 places so a
 * price worked out in floats elsewhere (0.1 + 0.2) loses its noise, not its value.
 * @param {number} n a finite number
 * @returns {Decimal}
 */
export function decimalOfNumber(n) {
  const exact = parseDecimal(n);
  if (exact === null) throw new TypeError(`${n} isn't a finite number`);
  if (exact.scale <= PRICE_PLACES) return exact;
  const divisor = 10n ** BigInt(exact.scale - PRICE_PLACES);
  const magnitude = exact.units < 0n ? -exact.units : exact.units;
  const rounded = (magnitude + divisor / 2n) / divisor;
  return normalize(exact.units < 0n ? -rounded : rounded, PRICE_PLACES);
}
