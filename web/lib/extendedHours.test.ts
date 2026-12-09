import { marketSession } from "@crimsoncowlabs/el-dorado-market-calendar";
import { describe, expect, it } from "vitest";
import type { Candle } from "./api";
import { chartFreshnessState } from "./chartFreshness";
import { EXT_RANGES, historySessions, priceBarData, shownSessions } from "./extendedHours";

// Mon 2026-12-07 (EST, UTC-5), a trading day after the overnight launch.
const at = (iso: string) => Date.parse(iso) / 1000;
const bar = (time: number, open = 100, close = 101): Candle => ({ time, open, high: 102, low: 99, close, volume: 0 });
const EARLY = bar(at("2026-12-07T10:00:00Z")); // 05:00 ET
const CORE = bar(at("2026-12-07T15:00:00Z")); // 10:00 ET
const CORE_DOWN = bar(at("2026-12-07T15:05:00Z"), 101, 100);
const LATE = bar(at("2026-12-07T22:00:00Z"), 101, 100); // 17:00 ET
const OVERNIGHT = bar(at("2026-12-08T03:00:00Z")); // 22:00 ET

describe("EXT_RANGES", () => {
  it("is the intraday Chart Windows: 1D, 5D and 1M", () => {
    expect([...EXT_RANGES]).toEqual(["1D", "5D", "1M"]);
  });
});

describe("historySessions", () => {
  it("asks for every session only with EXT on, on an intraday window", () => {
    expect(historySessions("1D", true)).toBe("all");
    expect(historySessions("5D", true)).toBe("all");
    expect(historySessions("1M", true)).toBe("all");
    expect(historySessions("1D", false)).toBe("core");
    expect(historySessions("6M", true)).toBe("core");
  });
});

describe("shownSessions", () => {
  it("is core only with EXT off, whatever the bars", () => {
    expect([...shownSessions({ ext: false, candles: [EARLY, CORE, LATE, OVERNIGHT] })]).toEqual(["core"]);
  });

  it("adds the extended sessions the served bars cover with EXT on", () => {
    expect(shownSessions({ ext: true, candles: [EARLY, CORE, LATE] })).toEqual(new Set(["core", "early", "late"]));
    expect(shownSessions({ ext: true, candles: [CORE, LATE] })).toEqual(new Set(["core", "late"]));
  });

  it("is core only with EXT on when the source served no extended-hours bars", () => {
    expect([...shownSessions({ ext: true, candles: [CORE] })]).toEqual(["core"]);
    expect([...shownSessions({ ext: true, candles: undefined })]).toEqual(["core"]);
  });

  it("counts overnight only once the served bars include overnight ones", () => {
    expect(shownSessions({ ext: true, candles: [EARLY, CORE, LATE] }).has("overnight")).toBe(false);
    expect(shownSessions({ ext: true, candles: [CORE, OVERNIGHT] }).has("overnight")).toBe(true);
  });
});

describe("shownSessions feeding the freshness label", () => {
  const label = (ext: boolean, candles: Candle[], nowIso: string) => {
    const now = Date.parse(nowIso);
    return chartFreshnessState({
      range: "1D",
      equitySession: marketSession(new Date(now)).equity,
      shownSessions: shownSessions({ ext, candles }),
      quoteHasError: false,
      lastQuoteUpdatedAt: now - 500,
      now,
    });
  };

  it("reads LIVE in early with EXT on and early bars served, CLOSED with EXT off", () => {
    expect(label(true, [EARLY, CORE, LATE], "2026-12-07T10:30:00Z")).toBe("live");
    expect(label(false, [CORE], "2026-12-07T10:30:00Z")).toBe("closed");
  });

  it("reads CLOSED in early with EXT on when the source served core bars only", () => {
    expect(label(true, [CORE], "2026-12-07T10:30:00Z")).toBe("closed");
  });

  it("reads CLOSED overnight with EXT on and Yahoo-like bars (no overnight ones)", () => {
    expect(label(true, [EARLY, CORE, LATE], "2026-12-08T03:30:00Z")).toBe("closed");
  });
});

describe("priceBarData", () => {
  it("with EXT off, is the plain OHLC data, with no per-bar colour", () => {
    expect(priceBarData([EARLY, CORE, LATE], false)).toEqual(
      [EARLY, CORE, LATE].map((c) => ({ time: c.time, open: c.open, high: c.high, low: c.low, close: c.close }))
    );
  });

  it("with EXT on, dims the extended-hours bars and leaves core bars alone", () => {
    const [early, core, coreDown, late] = priceBarData([EARLY, CORE, CORE_DOWN, LATE], true);
    expect(core).not.toHaveProperty("color");
    expect(coreDown).not.toHaveProperty("color");
    expect(early).toMatchObject({ color: expect.any(String), borderColor: expect.any(String), wickColor: expect.any(String) });
    expect(late).toMatchObject({ color: expect.any(String), borderColor: expect.any(String), wickColor: expect.any(String) });
    // Up and down extended bars keep distinct (dimmed) colours.
    expect(early.color).not.toBe(late.color);
  });
});
