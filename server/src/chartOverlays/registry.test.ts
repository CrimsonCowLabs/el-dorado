import { describe, expect, it } from "vitest";
import type { ChartOverlayDefinition } from "@crimsoncowlabs/el-dorado-plugin-api";
import { createChartOverlayRegistry, defineChartOverlay, MAX_OVERLAY_EVENTS, overlayEvents } from "./registry.js";

// #164: the check every Chart Overlay passes, the core's and a Plugin's, and the check on the
// events it answers. The loader's tests cover a bad definition failing its Plugin.

const base: ChartOverlayDefinition = {
  id: "splits",
  name: "Splits",
  label: "S",
  color: "#ABCDEF",
  events: () => [{ date: "2026-01-02", title: "Split" }],
};

describe("defineChartOverlay", () => {
  it("copies a good definition, lower-casing its colour", () => {
    const checked = defineChartOverlay(base);
    expect(checked).toMatchObject({ id: "splits", name: "Splits", label: "S", color: "#abcdef" });
  });

  it("keeps a class instance's method bound to it", async () => {
    class Dates {
      id = "dates";
      name = "Dates";
      label = "D";
      color = "#ffffff";
      day = "2026-03-04";
      events() {
        return [{ date: this.day, title: "A day" }];
      }
    }
    const checked = defineChartOverlay(new Dates());
    expect(await overlayEvents(checked, { symbol: "AAPL" })).toEqual([{ date: "2026-03-04", title: "A day", details: [] }]);
  });

  it.each([
    [{ ...base, id: "Bad Id" }, /a Chart Overlay's id must be lower-case letters, digits and dashes/],
    [{ ...base, name: " " }, /the Chart Overlay "splits" needs a name/],
    [{ ...base, label: "" }, /"splits"'s label must be one or two characters/],
    [{ ...base, label: "ABC" }, /"splits"'s label must be one or two characters/],
    [{ ...base, color: "blue" }, /"splits"'s color must be #rrggbb/],
    [{ ...base, description: 3 }, /"splits"'s description must be text/],
    [{ ...base, events: [] }, /"splits"'s events must be a function/],
    ["splits", /a Chart Overlay must be an object/],
  ])("refuses %o", (definition, message) => {
    expect(() => defineChartOverlay(definition as never)).toThrow(message);
  });
});

describe("overlayEvents", () => {
  const answering = (events: unknown) => defineChartOverlay({ ...base, events: async () => events as never });

  it("answers each event checked: a date or a time, its title, details, label and colour", async () => {
    const events = await overlayEvents(
      answering([
        { date: "2026-01-02", title: "Split", details: ["10 for 1"], label: "X", color: "#FF0000" },
        { time: 1_767_312_000, title: "At a moment" },
      ]),
      { symbol: "AAPL" }
    );
    expect(events).toEqual([
      { date: "2026-01-02", title: "Split", details: ["10 for 1"], label: "X", color: "#ff0000" },
      { time: 1_767_312_000, title: "At a moment", details: [] },
    ]);
  });

  it("is given the symbol", async () => {
    const asked: unknown[] = [];
    const overlay = defineChartOverlay({ ...base, events: (request) => (asked.push(request), []) });
    expect(await overlayEvents(overlay, { symbol: "MSFT" })).toEqual([]);
    expect(asked).toEqual([{ symbol: "MSFT" }]);
  });

  it("cuts a long title or detail line and keeps the first ten lines", async () => {
    const [event] = await overlayEvents(
      answering([{ date: "2026-01-02", title: "t".repeat(300), details: Array.from({ length: 12 }, (_, i) => `${i}`.repeat(250)) }]),
      { symbol: "AAPL" }
    );
    expect(event.title).toHaveLength(200);
    expect(event.details).toHaveLength(10);
    expect(event.details[0]).toHaveLength(200);
  });

  it.each([
    [null, /must answer a list of events/],
    [[{ title: "No when" }], /each event needs exactly one of date \(YYYY-MM-DD\) and time/],
    [[{ date: "2026-01-02", time: 5, title: "Both" }], /exactly one of date/],
    [[{ date: "2026-02-30", title: "No such day" }], /exactly one of date/],
    [[{ date: "2026-1-2", title: "Short" }], /exactly one of date/],
    [[{ time: Number.NaN, title: "NaN" }], /exactly one of date/],
    [[{ date: "2026-01-02", title: "" }], /each event needs a title/],
    [[{ date: "2026-01-02", title: "T", details: "one" }], /an event's details must be a list of text/],
    [[{ date: "2026-01-02", title: "T", label: "LONG" }], /an event's label must be one or two characters/],
    [[{ date: "2026-01-02", title: "T", color: "red" }], /an event's color must be #rrggbb/],
  ])("refuses an answer of %o", async (events, message) => {
    await expect(overlayEvents(answering(events), { symbol: "AAPL" })).rejects.toThrow(message);
  });

  it("refuses more than the most events one answer may have", async () => {
    const many = Array.from({ length: MAX_OVERLAY_EVENTS + 1 }, () => ({ date: "2026-01-02", title: "T" }));
    await expect(overlayEvents(answering(many), { symbol: "AAPL" })).rejects.toThrow(`at most ${MAX_OVERLAY_EVENTS} events`);
  });

  it("says so when the events throw", async () => {
    const overlay = defineChartOverlay({
      ...base,
      events: () => {
        throw new Error("hosted API down");
      },
    });
    await expect(overlayEvents(overlay, { symbol: "AAPL" })).rejects.toThrow("its events failed: hosted API down");
  });
});

describe("createChartOverlayRegistry", () => {
  it("lists and finds only the ones that can be used now, in registration order", () => {
    const registry = createChartOverlayRegistry();
    let on = true;
    registry.register({ key: "earnings", enabled: () => true, definition: defineChartOverlay({ ...base, id: "earnings" }) });
    registry.register({ key: "ex:splits", pluginId: "ex", enabled: () => on, definition: defineChartOverlay(base) });
    expect(registry.list().map((o) => o.key)).toEqual(["earnings", "ex:splits"]);
    on = false;
    expect(registry.list().map((o) => o.key)).toEqual(["earnings"]);
    expect(registry.get("ex:splits")).toBeUndefined();
    expect(registry.get("earnings")?.key).toBe("earnings");
  });

  it("refuses a key that is taken", () => {
    const registry = createChartOverlayRegistry();
    const entry = { key: "earnings", enabled: () => true, definition: defineChartOverlay(base) };
    registry.register(entry);
    expect(() => registry.register(entry)).toThrow('the Chart Overlay "earnings" is already registered');
  });
});
