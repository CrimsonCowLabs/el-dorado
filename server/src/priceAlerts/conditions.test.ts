import { describe, expect, it } from "vitest";
import { checkConditionList, seriesConditionAt, type ConditionCheck } from "./conditions.js";

// The condition model (#199): a flat AND of conditions, each read on its own.
const met = (state: string): ConditionCheck<string, string> => ({ kind: "checked", met: true, state, detail: `${state} holds` });
const unmet = (state: string): ConditionCheck<string, string> => ({ kind: "checked", met: false, state, detail: `${state} doesn't` });
const skip: ConditionCheck<string, string> = { kind: "skip" };

describe("checkConditionList", () => {
  it("holds only when every condition holds, keeping each one's state and detail in order", () => {
    expect(checkConditionList([met("a"), met("b")])).toEqual({ kind: "checked", met: true, states: ["a", "b"], details: ["a holds", "b holds"] });
    expect(checkConditionList([met("a"), unmet("b")])).toEqual({ kind: "checked", met: false, states: ["a", "b"], details: ["a holds", "b doesn't"] });
    expect(checkConditionList([unmet("a")])).toMatchObject({ met: false });
  });

  it("is skipped when any condition can't be read, so no condition's memory moves on alone", () => {
    expect(checkConditionList([met("a"), skip])).toEqual({ kind: "skip" });
  });

  it("never holds with no conditions", () => {
    expect(checkConditionList([])).toEqual({ kind: "skip" });
  });
});

describe("seriesConditionAt", () => {
  const fast = [1, 2, 3, 4];
  const slow = [2.5, 2.5, 2.5, 2.5];

  it("crosses on the bar where the line is on the other side from the bar before", () => {
    expect(seriesConditionAt("crossing-up", fast, slow, 0, 2)).toEqual({ met: true, value: 3, level: 2.5 });
    expect(seriesConditionAt("crossing-up", fast, slow, 0, 3)).toEqual({ met: false, value: 4, level: 2.5 });
    expect(seriesConditionAt("crossing-up", fast, slow, 0, 0)).toMatchObject({ met: false });
  });

  it("compares with a level where there is no other line, and holds a level condition while it does", () => {
    expect(seriesConditionAt("greater-than", fast, null, 2.5, 2)).toEqual({ met: true, value: 3, level: 2.5 });
    expect(seriesConditionAt("greater-than", fast, null, 2.5, 3)).toMatchObject({ met: true });
    expect(seriesConditionAt("crossing", fast, null, 2.5, 2)).toMatchObject({ met: true });
  });

  it("has nothing to say where a side has no value yet, and crosses nothing from a bar with none", () => {
    expect(seriesConditionAt("crossing-up", [null, 3], slow, 0, 0)).toBeNull();
    expect(seriesConditionAt("crossing-up", [null, 3], slow, 0, 1)).toEqual({ met: false, value: 3, level: 2.5 });
    expect(seriesConditionAt("crossing-up", fast, [null, 2.5], 0, 0)).toBeNull();
    expect(seriesConditionAt("crossing-up", fast, [null, 2.5], 0, 1)).toEqual({ met: false, value: 2, level: 2.5 });
  });
});
