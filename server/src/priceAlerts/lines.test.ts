import { describe, expect, it } from "vitest";
import type { Drawing } from "../drawings.js";
import { canCarryAlert, lineAlertPrice, lineKey, lineLevelAt, lineName } from "./lines.js";

// Price Alerts on line Drawings (#166): a line's level at an instant, as the checks read it.
// Points are Unix seconds; the instant is epoch milliseconds, as a quote's time is.
const T0 = 1_767_000_000;
const DAY = 86_400;
const ms = (seconds: number) => seconds * 1000;

const line = (tool: string, points: Array<[number, number]>): Drawing => ({
  id: "d-1",
  symbol: "AAPL",
  tool,
  points: points.map(([time, price]) => ({ time, price })),
  style: { color: "#4fc3f7", width: 2, dash: "solid" },
  locked: false,
  hidden: false,
});

describe("lineLevelAt", () => {
  it("is a horizontal line's price at every time", () => {
    const h = line("hline", [[T0, 150]]);
    expect(lineLevelAt(h, ms(T0 - 10 * DAY))).toBe(150);
    expect(lineLevelAt(h, ms(T0 + 10 * DAY))).toBe(150);
  });

  it("is a horizontal ray's price from its point on, and nothing before it", () => {
    const h = line("hray", [[T0, 150]]);
    expect(lineLevelAt(h, ms(T0))).toBe(150);
    expect(lineLevelAt(h, ms(T0 + 3 * DAY))).toBe(150);
    expect(lineLevelAt(h, ms(T0 - 1))).toBeNull();
  });

  it("follows a trend line's slope between its points and past them", () => {
    const t = line("trend", [
      [T0, 100],
      [T0 + DAY, 110],
    ]);
    expect(lineLevelAt(t, ms(T0))).toBe(100);
    expect(lineLevelAt(t, ms(T0 + DAY / 2))).toBeCloseTo(105);
    expect(lineLevelAt(t, ms(T0 + 3 * DAY))).toBeCloseTo(130);
    expect(lineLevelAt(t, ms(T0 - DAY))).toBeCloseTo(90);
  });

  it("is the same whichever way round a trend line's points were placed", () => {
    const forward = line("trend", [
      [T0, 100],
      [T0 + DAY, 110],
    ]);
    const back = line("trend", [
      [T0 + DAY, 110],
      [T0, 100],
    ]);
    expect(lineLevelAt(back, ms(T0 + 2 * DAY))).toBeCloseTo(lineLevelAt(forward, ms(T0 + 2 * DAY))!);
  });

  it("extends an extended line both ways", () => {
    const e = line("extended", [
      [T0, 100],
      [T0 + DAY, 90],
    ]);
    expect(lineLevelAt(e, ms(T0 + 2 * DAY))).toBeCloseTo(80);
    expect(lineLevelAt(e, ms(T0 - DAY))).toBeCloseTo(110);
  });

  it("extends a ray only from its first point through its second", () => {
    const r = line("ray", [
      [T0, 100],
      [T0 + DAY, 110],
    ]);
    expect(lineLevelAt(r, ms(T0 + 2 * DAY))).toBeCloseTo(120);
    expect(lineLevelAt(r, ms(T0))).toBe(100);
    expect(lineLevelAt(r, ms(T0 - 1))).toBeNull();
    // Drawn leftwards, it runs into the past and has no level after its first point.
    const left = line("ray", [
      [T0, 100],
      [T0 - DAY, 110],
    ]);
    expect(lineLevelAt(left, ms(T0 - 2 * DAY))).toBeCloseTo(120);
    expect(lineLevelAt(left, ms(T0 + 1))).toBeNull();
  });

  it("has no level for a sloped line whose points share a time, nor for a tool that carries no alert", () => {
    expect(
      lineLevelAt(
        line("trend", [
          [T0, 100],
          [T0, 110],
        ]),
        ms(T0)
      )
    ).toBeNull();
    expect(lineLevelAt(line("vline", [[T0, 100]]), ms(T0))).toBeNull();
    expect(
      lineLevelAt(
        line("rect", [
          [T0, 100],
          [T0 + DAY, 110],
        ]),
        ms(T0)
      )
    ).toBeNull();
  });
});

describe("the line tools", () => {
  it("are the ones with one price at each time", () => {
    expect(["trend", "ray", "extended", "hline", "hray"].every(canCarryAlert)).toBe(true);
    expect(["vline", "rect", "fib", "channel", "text", "measure", "nope"].some(canCarryAlert)).toBe(false);
    expect(lineName("trend")).toBe("trend line");
    expect(lineName("hray")).toBe("horizontal ray");
  });

  it("key a Drawing by where it is, so a move is told apart from a restyle", () => {
    const h = line("hline", [[T0, 150]]);
    const restyled: Drawing = { ...h, style: { ...h.style, color: "#ffb020" }, locked: true };
    expect(lineKey(restyled)).toBe(lineKey(h));
    expect(lineKey({ ...h, points: [{ time: T0, price: 151 }] })).not.toBe(lineKey(h));
  });
});

describe("lineAlertPrice", () => {
  const hline = (price: number, symbol?: string) => ({ tool: "hline", points: [{ time: 0, price }], ...(symbol && { symbol }) });

  it("keeps a ticker's line's level above 0, and none at or below it", () => {
    expect(lineAlertPrice(hline(200.456, "AAPL"), 0)).toBe(200.46);
    expect(lineAlertPrice(hline(-5, "AAPL"), 0)).toBeNull();
    expect(lineAlertPrice(hline(0), 0)).toBeNull();
  });

  it("keeps a Spread's line's level of 0 or less (#211), as its value may be", () => {
    expect(lineAlertPrice(hline(-160.256, "AAPL - MSFT"), 0)).toBe(-160.26);
    expect(lineAlertPrice(hline(0, "AAPL - MSFT"), 0)).toBe(0);
  });
});
