import { describe, expect, it } from "vitest";
import { abs, decimalOfNumber, negate, parseDecimal, plus, sign, toDecimalString, toNumber, withSign } from "./decimal.js";

// The plugin's exact decimals (#23): tastytrade's money and quantities are JSON strings, to be
// read "with a decimal type, never a binary float". Arithmetic on them is exact; a decimal
// becomes a JavaScript number only where it enters a Broker contract shape.

const text = (/** @type {unknown} */ value) => {
  const d = parseDecimal(value);
  return d === null ? null : toDecimalString(d);
};

describe("parseDecimal", () => {
  it("accepts the strings tastytrade sends", () => {
    expect(text("100")).toBe("100");
    expect(text("27.74")).toBe("27.74");
    expect(text("-0.5")).toBe("-0.5");
    expect(text("2.0")).toBe("2");
    expect(text(" 150.250 ")).toBe("150.25");
    expect(text("+3")).toBe("3");
    expect(text(".5")).toBe("0.5");
    expect(text("-0")).toBe("0");
    expect(text("1.5e-7")).toBe("0.00000015");
    expect(text("12345678901234567890.123456789")).toBe("12345678901234567890.123456789");
  });

  it("refuses empty or non-numeric values", () => {
    for (const bad of ["", "   ", "abc", "1.2.3", "NaN", "Infinity", "1,000", "$5", "-", ".", "1e", "1e99999999", "1e400", "-1e400", null, undefined, {}, true]) {
      expect(parseDecimal(bad)).toBeNull();
    }
  });

  it("takes a finite number, now and then sent in place of a string, by its shortest spelling", () => {
    expect(text(150.25)).toBe("150.25");
    expect(text(1e-7)).toBe("0.0000001");
    expect(text(Number.NaN)).toBeNull();
    expect(text(Infinity)).toBeNull();
  });
});

describe("toNumber", () => {
  it("is the nearest number to the decimal", () => {
    expect(toNumber(/** @type {any} */ (parseDecimal("27.74")))).toBe(27.74);
    expect(toNumber(/** @type {any} */ (parseDecimal("-0.5")))).toBe(-0.5);
    expect(Object.is(toNumber(/** @type {any} */ (parseDecimal("-0"))), 0)).toBe(true);
  });
});

describe("decimalOfNumber", () => {
  it("is the price the core sent, spelled exactly as it reads, to at most 6 places", () => {
    expect(toDecimalString(decimalOfNumber(0.85))).toBe("0.85");
    expect(toDecimalString(decimalOfNumber(149))).toBe("149");
    expect(toDecimalString(decimalOfNumber(1e-7))).toBe("0");
    expect(toDecimalString(decimalOfNumber(0.0000005))).toBe("0.000001");
    // A price worked out in floats elsewhere loses its noise, not its value.
    expect(toDecimalString(decimalOfNumber(0.1 + 0.2))).toBe("0.3");
    expect(toDecimalString(decimalOfNumber(1.0000005))).toBe("1.000001");
  });
});

describe("arithmetic", () => {
  const d = (/** @type {string} */ s) => /** @type {import("./decimal.js").Decimal} */ (parseDecimal(s));

  it("adds exactly, where floats wouldn't", () => {
    expect(toDecimalString(plus(plus(d("0.1"), d("0.2")), d("0.035")))).toBe("0.335");
    expect(toDecimalString(plus(d("0.1"), negate(d("0.3"))))).toBe("-0.2");
    expect(toDecimalString(plus(d("100"), d("-100.00")))).toBe("0");
  });

  it("knows a decimal's sign and size", () => {
    expect(toDecimalString(abs(d("-2.5")))).toBe("2.5");
    expect(toDecimalString(negate(d("-2.5")))).toBe("2.5");
    expect([sign(d("-0.001")), sign(d("0.000")), sign(d("7"))]).toEqual([-1, 0, 1]);
    expect([withSign(d("2.5"), true), withSign(d("-2.5"), true), withSign(d("-2.5"), false)].map(toDecimalString)).toEqual(["-2.5", "-2.5", "2.5"]);
  });
});
