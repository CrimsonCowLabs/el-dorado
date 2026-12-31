import { describe, expect, it, vi } from "vitest";
import type { ISeriesApi, SeriesType } from "lightweight-charts";
import type { BrokerLine } from "../../lib/chartBrokerLines";
import { DOWN, UP } from "../../lib/chartTypes";
import { BrokerLinesLayer, TAG } from "./chartBrokerLinesLayer";

// #214: the order and position lines across the price pane at their prices, placed by the price
// series' scale, each price on the price axis.

function fakeSeries() {
  return {
    attachPrimitive: vi.fn(),
    detachPrimitive: vi.fn(),
    priceToCoordinate: (price: number) => (price > 1000 ? null : 500 - 2 * price),
    priceFormatter: () => ({ format: (p: number) => p.toFixed(2) }),
  } as unknown as ISeriesApi<SeriesType>;
}

const line = (over: Partial<BrokerLine>): BrokerLine => ({
  key: "order:3:o1",
  kind: "order",
  portfolioId: 3,
  orderId: "o1",
  side: "BUY",
  price: 100,
  color: UP,
  dashed: true,
  title: "BUY 10 LMT · Paper",
  pnl: null,
  ...over,
});

function fakeTarget() {
  const strokes: Array<{ style: string; dash: number[]; y: number }> = [];
  const texts: Array<{ text: string; x: number; y: number; style: string }> = [];
  let dash: number[] = [];
  let y = 0;
  const ctx = {
    font: "",
    textAlign: "",
    textBaseline: "",
    lineWidth: 1,
    strokeStyle: "",
    fillStyle: "",
    save: () => {},
    restore: () => {},
    setLineDash: (d: number[]) => {
      dash = d;
    },
    beginPath: () => {},
    moveTo: (_x: number, at: number) => {
      y = at;
    },
    lineTo: () => {},
    stroke: () => strokes.push({ style: ctx.strokeStyle, dash, y }),
    measureText: (text: string) => ({ width: text.length * 5 }),
    fillRect: () => {},
    strokeRect: () => {},
    fillText: (text: string, x: number, at: number) => texts.push({ text, x, y: at, style: ctx.fillStyle }),
  };
  const target = { useMediaCoordinateSpace: (fn: (scope: unknown) => void) => fn({ context: ctx, mediaSize: { width: 400, height: 500 } }) };
  return { target, strokes, texts };
}

describe("BrokerLinesLayer", () => {
  it("draws an order dashed and a position solid at their prices, each titled at the right edge, its price on the axis", () => {
    const layer = new BrokerLinesLayer();
    layer.attachTo(fakeSeries());
    layer.setLines([
      line({}),
      line({ key: "position:3:AAPL", kind: "position", orderId: null, price: 50, color: DOWN, dashed: false, title: "LONG 1 · P&L \u22121.00 · Paper", pnl: -1 }),
      line({ key: "order:3:far", price: 5000 }),
    ]);
    const { target, strokes, texts } = fakeTarget();
    layer.paneViews()[0].renderer()!.draw(target as never);
    expect(strokes).toEqual([
      { style: UP, dash: [6, 4], y: 300.5 },
      { style: DOWN, dash: [], y: 400.5 },
    ]);
    expect(texts.map((t) => [t.text, t.x, t.y, t.style])).toEqual([
      ["BUY 10 LMT · Paper", 400 - TAG.right - TAG.pad, 300.5, UP],
      ["LONG 1 · P&L \u22121.00 · Paper", 400 - TAG.right - TAG.pad, 400.5, DOWN],
    ]);
    const axis = layer.priceAxisViews();
    expect(axis.map((v) => [v.text(), v.coordinate(), v.backColor(), v.visible?.()])).toEqual([
      ["100.00", 300, UP, true],
      ["50.00", 400, DOWN, true],
      ["5000.00", -1, UP, false],
    ]);
  });

  it("comes off its series when detached, and draws nothing there", () => {
    const series = fakeSeries();
    const layer = new BrokerLinesLayer();
    layer.attachTo(series);
    layer.detach();
    expect(series.detachPrimitive).toHaveBeenCalledWith(layer);
    expect(layer.priceAxisViews()).toEqual([]);
  });
});
