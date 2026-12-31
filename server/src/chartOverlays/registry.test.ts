import { describe, expect, it } from "vitest";
import type { ChartOverlayDefinition } from "@crimsoncowlabs/el-dorado-plugin-api";
import { createChartOverlayRegistry, defineChartOverlay, MAX_OVERLAY_EVENTS, MAX_OVERLAY_HISTOGRAM_ROWS, MAX_OVERLAY_HISTOGRAMS, MAX_OVERLAY_HISTORY_LINES, MAX_OVERLAY_HISTORY_POINTS, MAX_OVERLAY_LINES, overlayEvents, overlayLevels } from "./registry.js";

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

// #192: a Chart Overlay that draws price levels, in parts, in place of marking events.
describe("a levels Chart Overlay", () => {
  const { events: _events, ...noEvents } = base;
  const levelsBase: ChartOverlayDefinition = {
    ...noEvents,
    id: "pivots",
    parts: [
      { id: "pivot", name: "Pivot" },
      { id: "range", name: "Range" },
    ],
    choiceName: "Period",
    levels: () => ({ lines: [] }),
  };
  const histogram = (over: Record<string, unknown>) => ({
    lines: [],
    histograms: [{ part: "range", title: "OI", series: [{ name: "Calls", color: "#ffb020" }], rows: [{ price: 1, values: [1] }], ...over }],
  });
  const answering = (answer: unknown) => defineChartOverlay({ ...levelsBase, levels: async () => answer as never });

  it("is checked and copied with its parts and choice name", () => {
    expect(defineChartOverlay(levelsBase)).toMatchObject({ id: "pivots", parts: levelsBase.parts, choiceName: "Period" });
  });

  it.each([
    [{ ...levelsBase, events: base.events }, /has both events and levels/],
    [{ ...levelsBase, levels: 3 }, /levels must be a function/],
    [{ ...levelsBase, parts: undefined }, /needs its parts/],
    [{ ...levelsBase, parts: [] }, /needs its parts/],
    [{ ...levelsBase, parts: [{ id: "Bad", name: "Bad" }] }, /parts must each be \{ id, name \}/],
    [{ ...levelsBase, parts: [{ id: "a", name: "A" }, { id: "a", name: "B" }] }, /parts must each have their own id/],
    [{ ...levelsBase, choiceName: "" }, /choiceName must be text/],
    [{ ...base, parts: levelsBase.parts }, /only a Chart Overlay with levels can have/],
  ])("refuses %o", (definition, message) => {
    expect(() => defineChartOverlay(definition as never)).toThrow(message);
  });

  it("answers its levels checked, every list there", async () => {
    const levels = await overlayLevels(
      answering({
        lines: [{ part: "pivot", price: 101.5, title: "Pivot", color: "#FF0000" }],
        bands: [{ part: "range", halfWidth: 2, title: "Range" }],
        histograms: [
          {
            part: "range",
            title: "Open interest",
            series: [{ name: "Calls", color: "#FFB020" }, { name: "Puts", color: "#9da3ab" }],
            rows: [{ price: 100, values: [1200, null] }, { price: 105, values: [0, 30] }],
          },
        ],
        history: [{ part: "pivot", color: "#FF0000", points: [{ date: "2026-12-29", price: 101 }, { date: "2026-12-24", price: 99.5 }] }, { part: "range", points: [] }],
        choices: ["day", "week"],
        choice: "day",
        source: "nasdaq",
        delayed: true,
        notes: [{ part: "range", text: "Wide today" }, { part: ["pivot", "range", "pivot"], text: "Both from the close" }, { text: "From the close" }],
      }),
      { symbol: "AAPL" }
    );
    expect(levels).toEqual({
      lines: [{ part: "pivot", price: 101.5, title: "Pivot", color: "#ff0000" }],
      bands: [{ part: "range", halfWidth: 2, title: "Range" }],
      histograms: [
        {
          part: "range",
          title: "Open interest",
          series: [{ name: "Calls", color: "#ffb020" }, { name: "Puts", color: "#9da3ab" }],
          rows: [{ price: 100, values: [1200, null] }, { price: 105, values: [0, 30] }],
        },
      ],
      history: [{ part: "pivot", color: "#ff0000", points: [{ date: "2026-12-24", price: 99.5 }, { date: "2026-12-29", price: 101 }] }, { part: "range", points: [] }],
      choices: ["day", "week"],
      choice: "day",
      source: "nasdaq",
      delayed: true,
      notes: [{ part: "range", text: "Wide today" }, { part: ["pivot", "range"], text: "Both from the close" }, { text: "From the close" }],
    });
    expect(await overlayLevels(answering({ lines: [] }), { symbol: "AAPL" })).toEqual({ lines: [], bands: [], histograms: [], history: [], choices: [], notes: [] });
  });

  it.each([
    [null, /must answer \{ lines, bands \}/],
    [{}, /must answer a list of lines/],
    [{ lines: [{ part: "other", price: 1, title: "X" }] }, /must name one of its parts/],
    [{ lines: [{ part: "pivot", price: Number.NaN, title: "X" }] }, /each line needs a price/],
    [{ lines: [{ part: "pivot", price: 1, title: "" }] }, /needs a title/],
    [{ lines: [], bands: [{ part: "range", halfWidth: 0, title: "X" }] }, /positive halfWidth/],
    [{ lines: [], delayed: "yes" }, /delayed must be true or false/],
    [histogram({ part: "other" }), /must name one of its parts/],
    [histogram({ title: "" }), /needs a title/],
    [histogram({ series: [] }), /1 to 4 series/],
    [histogram({ series: Array.from({ length: 5 }, () => ({ name: "S", color: "#ffb020" })) }), /1 to 4 series/],
    [histogram({ series: [{ name: "Calls", color: "amber" }] }), /series must each be \{ name, color \}/],
    [histogram({ series: [{ name: "Calls", color: "#ffb020" }, { name: "Calls", color: "#9da3ab" }], rows: [] }), /each have their own name/],
    [histogram({ rows: [{ price: Number.NaN, values: [1] }] }), /rows must each be \{ price, values \}/],
    [histogram({ rows: [{ price: 1, values: [1, 2] }] }), /a value per series/],
    [histogram({ rows: [{ price: 1, values: [-1] }] }), /zero or more, or null/],
    [histogram({ rows: [{ price: 1, values: [Number.POSITIVE_INFINITY] }] }), /zero or more, or null/],
    [histogram({ rows: [{ price: 1, values: [1] }, { price: 1, values: [2] }] }), /each have their own price/],
    [{ lines: [], histograms: Array.from({ length: MAX_OVERLAY_HISTOGRAMS + 1 }, () => ({ part: "range", title: "OI", series: [{ name: "C", color: "#ffb020" }], rows: [] })) }, /at most 5 histograms/],
    [histogram({ rows: Array.from({ length: MAX_OVERLAY_HISTOGRAM_ROWS + 1 }, (_, i) => ({ price: i, values: [1] })) }), /at most 1000 rows/],
    [{ lines: [], history: [{ part: "other", points: [] }] }, /must name one of its parts/],
    [{ lines: [], history: [{ part: "pivot", color: "red", points: [] }] }, /color must be #rrggbb/],
    [{ lines: [], history: [{ part: "pivot", points: [{ date: "2026-02-30", price: 1 }] }] }, /\{ date: YYYY-MM-DD, price \}/],
    [{ lines: [], history: [{ part: "pivot", points: [{ date: "2026-12-29", price: Number.NaN }] }] }, /\{ date: YYYY-MM-DD, price \}/],
    [{ lines: [], history: [{ part: "pivot", points: [{ date: "2026-12-29", price: 1 }, { date: "2026-12-29", price: 2 }] }] }, /each have their own day/],
    [{ lines: [], history: Array.from({ length: MAX_OVERLAY_HISTORY_LINES + 1 }, () => ({ part: "pivot", points: [] })) }, /at most 20 history lines/],
    [{ lines: [], history: [{ part: "pivot", points: Array.from({ length: MAX_OVERLAY_HISTORY_POINTS + 1 }, (_, i) => ({ date: new Date(Date.UTC(2020, 0, 1 + i)).toISOString().slice(0, 10), price: 1 })) }] }, /at most 1000 points/],
    [{ lines: [], notes: ["a note"] }, /notes must each be \{ part\?, text \}/],
    [{ lines: [], notes: [{ part: "other", text: "X" }] }, /must name one of its parts/],
    [{ lines: [], notes: [{ part: ["pivot", "other"], text: "X" }] }, /must name one of its parts/],
    [{ lines: [], notes: [{ part: [], text: "X" }] }, /must name at least one/],
    [{ lines: Array.from({ length: MAX_OVERLAY_LINES + 1 }, () => ({ part: "pivot", price: 1, title: "X" })) }, /at most 100 lines/],
  ])("refuses the answer %o", async (answer, message) => {
    await expect(overlayLevels(answering(answer), { symbol: "AAPL" })).rejects.toThrow(message);
  });

  it("says a throw is its levels failing, and that it has no events", async () => {
    const failing = defineChartOverlay({ ...levelsBase, levels: () => { throw new Error("down"); } });
    await expect(overlayLevels(failing, { symbol: "AAPL" })).rejects.toThrow("its levels failed: down");
    await expect(overlayEvents(failing, { symbol: "AAPL" })).rejects.toThrow("it draws levels, not events");
    await expect(overlayLevels(defineChartOverlay(base), { symbol: "AAPL" })).rejects.toThrow("it marks events, not levels");
  });
});
