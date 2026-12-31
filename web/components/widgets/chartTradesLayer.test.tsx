import { describe, expect, it, vi } from "vitest";
import type { IChartApi, ISeriesApi, SeriesType } from "lightweight-charts";
import type { BacktestTrade } from "../../lib/backtest";
import type { TradeMark } from "../../lib/backtestChart";
import { DOWN, UP } from "../../lib/chartTypes";
import { ARROW, TradesLayer } from "./chartTradesLayer";

// #205: a Backtest's trades drawn as a series primitive: bar n's centre is at x = 10 + 20n and
// price p at y = 400 - 2p, so a fill is drawn where its bar and price are.

const chart = { timeScale: () => ({ logicalToCoordinate: (l: number) => 10 + 20 * l }) } as unknown as IChartApi;
const series = { attachPrimitive: vi.fn(), detachPrimitive: vi.fn(), priceToCoordinate: (p: number) => 400 - 2 * p } as unknown as ISeriesApi<SeriesType>;

type Op = { op: string; args: number[]; fillStyle?: string; strokeStyle?: string; dash?: number[] };
function draw(layer: TradesLayer): Op[] {
  const ops: Op[] = [];
  let dash: number[] = [];
  const ctx = {
    fillStyle: "",
    strokeStyle: "",
    lineWidth: 1,
    globalAlpha: 1,
    font: "",
    textAlign: "",
    textBaseline: "",
    save() {},
    restore() {},
    setLineDash: (d: number[]) => (dash = d),
    beginPath() {},
    closePath() {},
    moveTo: (...args: number[]) => ops.push({ op: "moveTo", args }),
    lineTo: (...args: number[]) => ops.push({ op: "lineTo", args }),
    arc: (...args: number[]) => ops.push({ op: "arc", args: args.slice(0, 3) }),
    fill: () => ops.push({ op: "fill", args: [], fillStyle: ctx.fillStyle }),
    stroke: () => ops.push({ op: "stroke", args: [], strokeStyle: ctx.strokeStyle, dash }),
    fillText: (text: string, x: number, y: number) => ops.push({ op: `text ${text}`, args: [x, y], fillStyle: ctx.fillStyle }),
  };
  const target = { useMediaCoordinateSpace: (fn: (scope: unknown) => void) => fn({ context: ctx, mediaSize: { width: 1000, height: 400 } }) };
  layer.paneViews()[0].renderer()!.draw(target as never);
  return ops;
}

const trade = (over: Partial<BacktestTrade>): BacktestTrade => ({
  id: 1,
  side: "long",
  quantity: 1,
  entryTime: 0,
  entryPrice: 100,
  exitTime: 86_400,
  exitPrice: 110,
  open: false,
  pnl: 10,
  returnPercent: 10,
  ...over,
});

describe("TradesLayer (#205)", () => {
  it("draws a long trade's buy under its entry, its sell over its exit, its number, and a dashed line coloured by its P&L", () => {
    const layer = new TradesLayer(chart);
    layer.attachTo(series);
    const marks: TradeMark[] = [{ trade: trade({}), entry: 2, exit: 5 }];
    layer.setMarks(marks, 9);
    const ops = draw(layer);
    // The line from (50, 200) to (110, 180), green for a win.
    expect(ops.slice(0, 3)).toEqual([
      { op: "moveTo", args: [50, 200] },
      { op: "lineTo", args: [110, 180] },
      { op: "stroke", args: [], strokeStyle: UP, dash: [4, 3] },
    ]);
    // The buy: an up arrow whose tip is just under the entry price.
    expect(ops[3]).toEqual({ op: "moveTo", args: [50, 200 + ARROW.gap] });
    expect(ops.find((o) => o.op === "fill")?.fillStyle).toBe(UP);
    expect(ops.find((o) => o.op === "text 1")?.args[0]).toBe(50);
    // The sell: a down arrow whose tip is just over the exit price.
    const sell = ops.filter((o) => o.op === "moveTo")[2];
    expect(sell.args).toEqual([110, 180 - ARROW.gap]);
    expect(ops.filter((o) => o.op === "fill").map((o) => o.fillStyle)).toEqual([UP, DOWN]);
  });

  it("runs an open trade's line to the last bar at its marked price, ending in a ring, and draws a loss red", () => {
    const layer = new TradesLayer(chart);
    layer.attachTo(series);
    layer.setMarks(
      [
        { trade: trade({ id: 1, pnl: -3 }), entry: 1, exit: 2 },
        { trade: trade({ id: 2, side: "short", exitTime: null, open: true, exitPrice: 90 }), entry: 4, exit: null },
      ],
      9
    );
    const ops = draw(layer);
    const strokes = ops.filter((o) => o.op === "stroke");
    expect(strokes[0].strokeStyle).toBe(DOWN);
    // The open short: its sell over the entry, a line to bar 9 at 90, and a ring there.
    expect(ops).toContainEqual({ op: "lineTo", args: [190, 220] });
    expect(ops).toContainEqual({ op: "arc", args: [190, 220, 3.5] });
    expect(ops.filter((o) => o.op === "fill").map((o) => o.fillStyle)).toEqual([UP, DOWN, DOWN]);
  });

  it("draws the trade picked in the report last, its line solid amber, and nothing with no trades", () => {
    const layer = new TradesLayer(chart);
    layer.attachTo(series);
    layer.setMarks(
      [
        { trade: trade({ id: 1 }), entry: 1, exit: 2 },
        { trade: trade({ id: 2 }), entry: 4, exit: 6 },
      ],
      9
    );
    layer.setFocused(1);
    const ops = draw(layer);
    const lines = ops.filter((o) => o.op === "stroke" && o.dash);
    expect(lines.at(-1)).toMatchObject({ strokeStyle: "#ffb020", dash: [] });
    expect(ops.filter((o) => o.op.startsWith("text")).map((o) => o.op)).toEqual(["text 2", "text 1"]);

    layer.setMarks([], 9);
    expect(draw(layer)).toEqual([]);
  });
});
