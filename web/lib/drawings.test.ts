import { describe, expect, it } from "vitest";
import {
  DEFAULT_STYLE,
  EMPTY_HISTORY,
  HISTORY_LIMIT,
  LINE_TOOLS,
  TOOLS,
  newDrawing,
  readDrawing,
  recordEdit,
  redoEdit,
  undoEdit,
  type Drawing,
} from "./drawings";

// #160: one Drawing shape for every tool, and the undo history its edits make.

const trend = (): Drawing =>
  newDrawing("AAPL", "trend", [
    { time: 1_700_000_000, price: 100 },
    { time: 1_700_086_400, price: 110 },
  ]);

describe("newDrawing", () => {
  it("makes an unlocked, shown Drawing in the default style with its own id", () => {
    const a = trend();
    expect(a).toMatchObject({ symbol: "AAPL", tool: "trend", style: DEFAULT_STYLE, locked: false, hidden: false });
    expect(a.id).not.toBe(trend().id);
  });

  it("takes only as many points as the tool has", () => {
    expect(newDrawing("AAPL", "hline", [{ time: 1, price: 2 }, { time: 3, price: 4 }]).points).toEqual([{ time: 1, price: 2 }]);
  });

  it("has the six line tools, the trend line on Alt+T and the horizontal line on Alt+H", () => {
    expect(LINE_TOOLS).toEqual(["trend", "ray", "extended", "hline", "hray", "vline"]);
    expect(TOOLS.trend.shortcut).toBe("Alt+T");
    expect(TOOLS.hline.shortcut).toBe("Alt+H");
  });
});

describe("readDrawing", () => {
  it("reads back what it saves", () => {
    const d = { ...trend(), locked: true, hidden: true, style: { color: "#f0706a", width: 3 as const, dash: "dotted" as const } };
    expect(readDrawing(JSON.parse(JSON.stringify(d)))).toEqual(d);
  });

  it("leaves out a Drawing it can't draw", () => {
    const d = trend();
    expect(readDrawing({ ...d, tool: "pitchfork" })).toBeNull();
    expect(readDrawing({ ...d, points: [d.points[0]] })).toBeNull();
    expect(readDrawing({ ...d, points: [d.points[0], { time: "x", price: 1 }] })).toBeNull();
    expect(readDrawing({ ...d, id: "" })).toBeNull();
    expect(readDrawing(null)).toBeNull();
  });

  it("defaults a style field it doesn't know", () => {
    expect(readDrawing({ ...trend(), style: { color: "red", width: 9, dash: "wavy" } })?.style).toEqual(DEFAULT_STYLE);
  });
});

describe("undo and redo", () => {
  it("undoes an edit by putting back the Drawing before it, and redoes it by putting back the one after", () => {
    const placed = trend();
    const moved = { ...placed, points: placed.points.map((p) => ({ ...p, price: p.price + 1 })) };
    let h = recordEdit(EMPTY_HISTORY, { before: null, after: placed });
    h = recordEdit(h, { before: placed, after: moved });

    const undo1 = undoEdit(h)!;
    expect(undo1.edit).toEqual({ before: placed, after: moved });
    const undo2 = undoEdit(undo1.history)!;
    expect(undo2.edit.before).toBeNull();
    expect(undoEdit(undo2.history)).toBeNull();

    const redo = redoEdit(undo2.history)!;
    expect(redo.edit).toEqual({ before: null, after: placed });
    expect(redoEdit(redo.history)!.edit.after).toEqual(moved);
  });

  it("forgets what was undone once there is a new edit", () => {
    const placed = trend();
    const h = undoEdit(recordEdit(EMPTY_HISTORY, { before: null, after: placed }))!.history;
    expect(redoEdit(recordEdit(h, { before: null, after: trend() }))).toBeNull();
  });

  it("records nothing for an edit that changed nothing, and keeps the last HISTORY_LIMIT edits", () => {
    const placed = trend();
    expect(recordEdit(EMPTY_HISTORY, { before: placed, after: { ...placed } })).toBe(EMPTY_HISTORY);
    let h = EMPTY_HISTORY;
    for (let i = 0; i < HISTORY_LIMIT + 5; i++) h = recordEdit(h, { before: null, after: trend() });
    expect(h.past).toHaveLength(HISTORY_LIMIT);
  });
});
