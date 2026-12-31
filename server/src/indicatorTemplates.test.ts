import Database from "better-sqlite3";
import { beforeEach, describe, expect, it } from "vitest";
import { openIndicatorTemplateStore, templateContentOf, TEMPLATES_PER_USER, type IndicatorTemplateStore } from "./indicatorTemplates.js";

// Indicator templates (#208): each User's named sets of a chart's Indicators, in the shape a
// chart widget keeps them.

const ANN = 1;
const BEA = 2;
const sma = { id: "sma-1", indicator: "sma", params: { length: 50 }, styles: { sma: { color: "#4FC3F7", width: 2 } } };
const rsi = { id: "rsi-1", indicator: "rsi", params: {}, styles: {} };
const content = { indicators: [sma, rsi], paneSizes: { price: 3, "rsi-1": 1 } };

let db: Database.Database;
let store: IndicatorTemplateStore;
beforeEach(() => {
  db = new Database(":memory:");
  store = openIndicatorTemplateStore(db, () => Date.UTC(2026, 11, 31));
});

describe("a template's content", () => {
  it("is a chart's Indicators and their panes' sizes, colours kept lower-case", () => {
    expect(templateContentOf(content)).toEqual({
      indicators: [{ ...sma, styles: { sma: { color: "#4fc3f7", width: 2 } } }, rsi],
      paneSizes: { price: 3, "rsi-1": 1 },
    });
    expect(templateContentOf({ indicators: [{ id: "x", indicator: "gone:thing" }] })).toEqual({
      indicators: [{ id: "x", indicator: "gone:thing", params: {}, styles: {} }],
      paneSizes: {},
    });
  });

  it("refuses anything that isn't one rather than mending it", () => {
    for (const bad of [
      null,
      { indicators: [] },
      { indicators: [sma, sma] },
      { indicators: [{ ...sma, id: "has space" }] },
      { indicators: [{ ...sma, params: { length: "50" } }] },
      { indicators: [{ ...sma, params: { length: Infinity } }] },
      { indicators: [{ ...sma, styles: { sma: { color: "red" } } }] },
      { indicators: [{ ...sma, styles: { sma: { width: 7 } } }] },
      { indicators: [{ ...sma, extra: 1 }] },
      { indicators: [sma], paneSizes: { "rsi-1": 1 } },
      { indicators: [sma], paneSizes: { price: 0 } },
      { indicators: Array.from({ length: 51 }, (_, i) => ({ ...sma, id: `sma-${i}` })) },
      { indicators: [sma], other: true },
    ]) {
      expect(templateContentOf(bad), JSON.stringify(bad)).toBeNull();
    }
  });
});

describe("a template's copies on another's output (#209)", () => {
  const smaOfRsi = { id: "sma-2", indicator: "sma", params: { length: 9 }, styles: {}, source: { copy: "rsi-1", output: "rsi" } };

  it("keep their sources, each another of the template's copies", () => {
    expect(templateContentOf({ indicators: [rsi, smaOfRsi] })?.indicators[1]).toEqual(smaOfRsi);
  });

  it("are refused when a source isn't another copy, goes round in a cycle or is too deep", () => {
    const chain = Array.from({ length: 6 }, (_, i) => ({ id: `s-${i}`, indicator: "sma", params: {}, styles: {}, ...(i > 0 && { source: { copy: `s-${i - 1}`, output: "sma" } }) }));
    expect(templateContentOf({ indicators: chain.slice(0, 5) })).not.toBeNull();
    for (const bad of [
      [smaOfRsi],
      [rsi, { ...smaOfRsi, source: { copy: "sma-2", output: "sma" } }],
      [{ ...rsi, source: { copy: "sma-2", output: "sma" } }, smaOfRsi],
      [rsi, { ...smaOfRsi, source: { copy: "rsi-1" } }],
      [rsi, { ...smaOfRsi, source: { copy: "rsi-1", output: "rsi", more: 1 } }],
      chain,
    ]) {
      expect(templateContentOf({ indicators: bad }), JSON.stringify(bad)).toBeNull();
    }
  });
});

describe("the template store", () => {
  it("keeps each User's own, by name whatever its case", () => {
    const b = store.create(ANN, " trend ", content);
    const a = store.create(ANN, "Momentum", { indicators: [rsi] });
    store.create(BEA, "Bea's", { indicators: [rsi] });
    expect(store.list(ANN).map((t) => t.name)).toEqual(["Momentum", "trend"]);
    expect(store.list(BEA).map((t) => t.name)).toEqual(["Bea's"]);
    expect(typeof b === "object" && b.paneSizes).toEqual({ price: 3, "rsi-1": 1 });
    expect(typeof a === "object" && store.get(BEA, a.id)).toBeNull();
    expect(typeof a === "object" && store.get(ANN, a.id)?.createdAt).toBe("2026-12-31T00:00:00.000Z");
  });

  it("refuses a name taken whatever its case, a bad one and one template too many", () => {
    store.create(ANN, "Trend", content);
    expect(store.create(ANN, "TREND", content)).toBe("taken");
    expect(store.create(BEA, "Trend", content)).not.toBe("taken");
    expect(store.create(ANN, "", content)).toBe("invalid");
    expect(store.create(ANN, "x".repeat(65), content)).toBe("invalid");
    expect(store.create(ANN, "Bad", { indicators: [] })).toBe("invalid");
    for (let i = 1; i < TEMPLATES_PER_USER; i++) store.create(ANN, `T${i}`, content);
    expect(store.create(ANN, "One more", content)).toBe("full");
  });

  it("renames a template or replaces what it holds, only the User's own", () => {
    const t = store.create(ANN, "Trend", content);
    store.create(ANN, "Other", content);
    if (typeof t === "string") throw new Error(t);
    expect(store.update(ANN, t.id, { name: "other" })).toBe("taken");
    expect(store.update(BEA, t.id, { name: "Mine" })).toBe("missing");
    expect(store.update(ANN, t.id, { content: { indicators: [] } })).toBe("invalid");
    const updated = store.update(ANN, t.id, { name: "Trend 2", content: { indicators: [rsi] } });
    expect(updated).toMatchObject({ name: "Trend 2", indicators: [rsi], paneSizes: {} });
    expect(store.update(ANN, t.id, { name: "trend 2" })).toMatchObject({ name: "trend 2" });
  });

  it("deletes only the User's own", () => {
    const t = store.create(ANN, "Trend", content);
    if (typeof t === "string") throw new Error(t);
    expect(store.remove(BEA, t.id)).toBe(false);
    expect(store.remove(ANN, t.id)).toBe(true);
    expect(store.list(ANN)).toEqual([]);
  });
});
