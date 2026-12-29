import { describe, expect, it } from "vitest";
import type { IndicatorDefinition } from "@crimsoncowlabs/el-dorado-plugin-api";
import { aheadOf, calculateIndicator, createIndicatorRegistry, defineIndicator, MAX_AHEAD_BARS, resolveParams } from "./registry.js";

// #162: the check every Indicator passes, the core's and a Plugin's, and the check on what its
// calculation answers. The loader's tests cover a bad definition failing its Plugin.

const base: IndicatorDefinition = {
  id: "close",
  name: "Close",
  placement: "price",
  parameters: [
    { key: "length", label: "Length", type: "integer", default: 3, min: 1, max: 10 },
    { key: "mult", label: "Multiplier", type: "number", default: 1.5 },
  ],
  outputs: [{ key: "value", label: "Value", color: "#ABCDEF" }],
  lookback: (p) => p.length,
  calculate: ({ bars }) => ({ value: bars.map((b) => b.close) }),
};
const bars = [1, 2, 3].map((close, time) => ({ time, open: close, high: close, low: close, close, volume: 0 }));

describe("defineIndicator", () => {
  it("copies a good definition, filling in a line's kind and lower-casing colours", () => {
    const checked = defineIndicator(base);
    expect(checked.outputs).toEqual([{ key: "value", label: "Value", kind: "line", color: "#abcdef" }]);
    expect(checked.parameters).toEqual(base.parameters);
  });

  it("keeps a class instance's methods bound to it", async () => {
    class Offset {
      id = "offset";
      name = "Offset";
      placement = "price" as const;
      parameters = [];
      outputs = [{ key: "value", label: "Value", color: "#ffffff" }];
      by = 2;
      lookback() {
        return this.by;
      }
      calculate({ bars: b }: { bars: readonly { close: number }[] }) {
        return { value: b.map((x) => x.close + this.by) };
      }
    }
    const checked = defineIndicator(new Offset());
    expect(checked.lookback({})).toBe(2);
    expect(await calculateIndicator(checked, bars, {})).toEqual({ value: [3, 4, 5] });
  });

  it.each([
    [{ ...base, name: " " }, /needs a name/],
    [{ ...base, parameters: [base.parameters[0], base.parameters[0]] }, /the parameter "length" is declared twice/],
    [{ ...base, parameters: [{ ...base.parameters[0], key: "Length" }] }, /a parameter's key must be lower-case/],
    [{ ...base, parameters: [{ ...base.parameters[0], type: "text" }] }, /type must be one of integer, number/],
    [{ ...base, outputs: [{ key: "v", label: "V", kind: "area", color: "#ffffff" }] }, /kind must be one of line, histogram, dots/],
    [{ ...base, outputs: [{ key: "v", label: "V", color: "#ffffff", negativeColor: "red" }] }, /negativeColor must be #rrggbb/],
    [{ ...base, lookback: () => { throw new Error("no"); } }, /lookback failed: no/],
    [{ ...base, lookback: () => 2.5 }, /lookback must answer a whole number/],
    // #163: fills between two outputs, and values past the last bar.
    [{ ...base, fills: {} }, /fills must be an array/],
    [{ ...base, fills: [{ key: "value", label: "Band", from: "value", to: "value", color: "#ffffff" }] }, /the fill "value" is declared twice/],
    [{ ...base, fills: [{ key: "band", label: "Band", from: "value", to: "other", color: "#ffffff" }] }, /the fill "band"'s to must be the key of one of its line or dots outputs/],
    [{ ...base, outputs: [...base.outputs, { key: "h", label: "H", kind: "histogram", color: "#ffffff" }], fills: [{ key: "band", label: "Band", from: "value", to: "h", color: "#ffffff" }] }, /the fill "band"'s to must be the key of one of its line or dots outputs/],
    [{ ...base, fills: [{ key: "band", label: "Band", from: "value", to: "value", color: "#ffffff" }] }, /the fill "band" must be between two different outputs/],
    [{ ...base, fills: [{ key: "band", label: " ", from: "value", to: "value", color: "#ffffff" }] }, /the fill "band" needs a label/],
    [{ ...base, ahead: 25 }, /ahead must be a function/],
    [{ ...base, ahead: () => -1 }, /ahead must answer a whole number from 0 to 500/],
    [{ ...base, ahead: () => MAX_AHEAD_BARS + 1 }, /ahead must answer a whole number from 0 to 500/],
  ])("refuses %o", (definition, message) => {
    expect(() => defineIndicator(definition as IndicatorDefinition)).toThrow(message);
  });
});

describe("defineIndicator's #163 additions", () => {
  const twoLines = {
    ...base,
    outputs: [
      { key: "a", label: "A", color: "#ffffff" },
      { key: "b", label: "B", kind: "dots" as const, color: "#000000" },
    ],
    fills: [{ key: "cloud", label: "Cloud", from: "a", to: "b", color: "#00FF00", negativeColor: "#FF0000" }],
    ahead: (p: Readonly<Record<string, number>>) => p.length - 1,
    calculate: ({ bars: b }: { bars: readonly unknown[] }) => ({ a: b.map(() => 1), b: b.map(() => 2) }),
  };

  it("keeps dots, fills with lower-cased colours, and ahead", () => {
    const checked = defineIndicator(twoLines);
    expect(checked.outputs[1].kind).toBe("dots");
    expect(checked.fills).toEqual([{ key: "cloud", label: "Cloud", from: "a", to: "b", color: "#00ff00", negativeColor: "#ff0000" }]);
    expect(aheadOf(checked, { length: 26 })).toBe(25);
    expect(aheadOf(defineIndicator(base), { length: 3 })).toBe(0);
  });

  it("asks for that many values past the last bar", async () => {
    const checked = defineIndicator({
      ...twoLines,
      calculate: ({ bars: b, params }) => ({
        a: [...b.map(() => 1), ...Array(params.length - 1).fill(9)],
        b: [...b.map(() => 2), ...Array(params.length - 1).fill(null)],
      }),
    });
    expect(await calculateIndicator(checked, bars, { length: 3, mult: 1 })).toEqual({ a: [1, 1, 1, 9, 9], b: [2, 2, 2, null, null] });
    await expect(calculateIndicator(defineIndicator(twoLines), bars, { length: 3, mult: 1 })).rejects.toThrow(
      /one value per bar, and 2 past the last, for the output "a"/
    );
  });
});

describe("resolveParams", () => {
  it("takes the values given within their bounds, defaults for the rest, and ignores keys it doesn't declare", () => {
    expect(resolveParams(base, { length: 5, other: 9 })).toEqual({ length: 5, mult: 1.5 });
    expect(resolveParams(base, undefined)).toEqual({ length: 3, mult: 1.5 });
    expect(() => resolveParams(base, { length: 11 })).toThrow("Length must be from 1 to 10");
    expect(() => resolveParams(base, { mult: "2" })).toThrow("Multiplier must be a finite number");
    const floorOnly = { ...base, parameters: [{ key: "n", label: "N", type: "integer" as const, default: 1, min: 1 }] };
    expect(() => resolveParams(floorOnly, { n: 0 })).toThrow("N must be 1 or more");
  });
});

describe("a parameter that must be less than another (#174)", () => {
  const fastSlow: IndicatorDefinition = {
    ...base,
    parameters: [
      { key: "fast", label: "Fast length", type: "integer", default: 12, min: 1, max: 100, lessThan: "slow" },
      { key: "slow", label: "Slow length", type: "integer", default: 26, min: 1, max: 100 },
    ],
    lookback: (p) => p.slow,
  };

  it("keeps lessThan on a good definition", () => {
    expect(defineIndicator(fastSlow).parameters[0].lessThan).toBe("slow");
  });

  it.each([
    [[{ ...fastSlow.parameters[0], lessThan: "medium" }, fastSlow.parameters[1]], /the parameter "fast"'s lessThan must be the key of another of its parameters/],
    [[{ ...fastSlow.parameters[0], lessThan: "fast" }, fastSlow.parameters[1]], /the parameter "fast"'s lessThan must be the key of another of its parameters/],
    [[{ ...fastSlow.parameters[0], lessThan: 26 }, fastSlow.parameters[1]], /the parameter "fast"'s lessThan must be the key of another of its parameters/],
    [[{ ...fastSlow.parameters[0], default: 26 }, fastSlow.parameters[1]], /the parameter "fast"'s default must be less than "slow"'s/],
  ])("refuses %o", (parameters, message) => {
    expect(() => defineIndicator({ ...fastSlow, parameters } as IndicatorDefinition)).toThrow(message);
  });

  it("refuses values that break it, a default included, naming the rule", () => {
    const checked = defineIndicator(fastSlow);
    expect(resolveParams(checked, { fast: 5, slow: 6 })).toEqual({ fast: 5, slow: 6 });
    expect(resolveParams(checked, {})).toEqual({ fast: 12, slow: 26 });
    expect(() => resolveParams(checked, { fast: 26, slow: 26 })).toThrow("Fast length must be less than Slow length");
    expect(() => resolveParams(checked, { fast: 30, slow: 26 })).toThrow("Fast length must be less than Slow length");
    expect(() => resolveParams(checked, { fast: 30 })).toThrow("Fast length must be less than Slow length");
    expect(() => resolveParams(checked, { slow: 12 })).toThrow("Fast length must be less than Slow length");
  });
});

describe("calculateIndicator", () => {
  it("takes an async calculation, and refuses an answer that isn't one finite value or null per bar for every output", async () => {
    const asyncOne = { ...base, calculate: async () => ({ value: [null, 2, 3] }) };
    expect(await calculateIndicator(asyncOne, bars, { length: 3, mult: 1 })).toEqual({ value: [null, 2, 3] });
    for (const [answer, message] of [
      [{ value: [1, 2] }, /one value per bar for the output "value"/],
      [{}, /one value per bar for the output "value"/],
      [{ value: [1, undefined, 3] }, /neither a finite number nor null/],
      [null, /must answer an object/],
    ] as const) {
      await expect(calculateIndicator({ ...base, calculate: () => answer as never }, bars, {})).rejects.toThrow(message);
    }
  });
});

describe("createIndicatorRegistry", () => {
  it("refuses a key that is taken", () => {
    const registry = createIndicatorRegistry();
    registry.register({ key: "close", enabled: () => true, definition: base });
    expect(() => registry.register({ key: "close", enabled: () => true, definition: base })).toThrow(/already registered/);
  });
});
