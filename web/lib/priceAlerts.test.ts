import { describe, expect, it } from "vitest";
import {
  alertDraftProblem,
  chartAlertLines,
  describeAlert,
  describeDeliveries,
  newAlertInput,
  noticeTime,
  roundAlertPrice,
  sentInput,
  activeLineAlerts,
  alertsOnDrawing,
  canCarryAlert,
  inputOf,
  lineLevelAt,
  newLineAlertInput,
  newIndicatorAlertInput,
  indicatorLineOptions,
  indicatorParamsProblem,
  lineOptionKey,
  sameLine,
  expiryProblem,
  isPastExpiry,
  ALERT_CONDITIONS_MAX,
  addConditionProblem,
  alertWaiting,
  type AlertConditionView,
  type PriceAlert,
} from "./priceAlerts";
import type { IndicatorInfo } from "./indicatorsApi";
import { newDrawing } from "./drawings";

// Price Alerts (#165) on the web app's side: how one reads, starts and is checked before it's sent.
const alert = {
  ...newAlertInput("AAPL", 200, "5m"),
  id: "a-1",
  createdAt: "2026-12-29T15:00:00.000Z",
  updatedAt: "2026-12-29T15:00:00.000Z",
  triggeredAt: null,
  lastFiredAt: null,
  allHours: false,
} satisfies PriceAlert;
/** An alert with its one condition changed. */
const one = <A extends { conditions: readonly AlertConditionView[] }>(a: A, change: Partial<AlertConditionView>): A => ({
  ...a,
  conditions: [{ ...a.conditions[0], ...change }],
});

describe("a new alert", () => {
  it("crosses the price picked, once, in core, at the chart's Bar Interval", () => {
    expect(newAlertInput("AAPL", 201.23456, "1h")).toEqual({
      symbol: "AAPL",
      conditions: [{ condition: "crossing", price: 201.23 }],
      firing: "once",
      interval: "1h",
      sessions: ["core"],
      note: "",
      status: "active",
    });
  });

  it("keeps a cheap symbol's price to four significant figures", () => {
    expect(roundAlertPrice(0.000123456)).toBe(0.0001235);
    expect(roundAlertPrice(1234.567)).toBe(1234.57);
  });
});

describe("describeAlert", () => {
  it("reads as its condition, firing and Market Sessions", () => {
    expect(describeAlert(alert)).toBe("Crossing 200.00 · once · core");
    expect(describeAlert({ ...one(alert, { condition: "crossing-up" }), firing: "once-per-bar", sessions: ["early", "core"] })).toBe(
      "Crossing up 200.00 · once per bar (5m) · early, core"
    );
    expect(describeAlert({ ...alert, sessions: ["overnight", "early", "core", "late"] })).toMatch(/all sessions$/);
    expect(describeAlert({ ...alert, allHours: true })).toMatch(/all hours$/);
  });
});

describe("an alert's draft", () => {
  it("needs a price above 0 and, for a stock, a Market Session", () => {
    expect(alertDraftProblem(alert, false)).toBeNull();
    expect(alertDraftProblem(one(alert, { price: Number.NaN }), false)).toMatch(/price/);
    expect(alertDraftProblem(one(alert, { price: 0 }), false)).toMatch(/price/);
    expect(alertDraftProblem({ ...alert, sessions: [] }, false)).toMatch(/Market Session/);
    expect(alertDraftProblem({ ...alert, sessions: [] }, true)).toBeNull();
  });

  it("is sent with a session for crypto, which is watched at all hours anyway, and its note trimmed", () => {
    expect(sentInput({ ...alert, sessions: [], note: " take profit " }, true)).toMatchObject({ sessions: ["core"], note: "take profit" });
  });

  it("takes an http(s) webhook URL, and sends none when it is left empty (#197)", () => {
    const hook = (url: string, body = "") => ({ ...alert, webhook: { url, body } });
    expect(alertDraftProblem(hook("http://192.168.1.20:5678/webhook"), false)).toBeNull();
    expect(alertDraftProblem(hook(""), false)).toBeNull();
    expect(alertDraftProblem(hook("ftp://x.example/"), false)).toMatch(/http/);
    expect(alertDraftProblem(hook("https://x.example/", "x".repeat(4001)), false)).toMatch(/4000/);
    expect(sentInput(hook("  "), false).webhook).toBeUndefined();
    expect(sentInput(hook(" https://x.example/h ", "{{ticker}}"), false).webhook).toEqual({ url: "https://x.example/h", body: "{{ticker}}" });
  });
});

describe("chartAlertLines", () => {
  it("draws only the active alerts", () => {
    const paused = { ...alert, id: "a-2", status: "paused" as const };
    const triggered = { ...alert, id: "a-3", status: "triggered" as const };
    expect(chartAlertLines([alert, paused, triggered])).toEqual([{ key: "a-1:0", alertId: "a-1", price: 200 }]);
    expect(chartAlertLines(undefined)).toEqual([]);
  });
});

describe("a notice", () => {
  it("says how its channels took it", () => {
    expect(describeDeliveries({ deliveries: {} })).toBe("");
    expect(describeDeliveries({ deliveries: { ntfy: { ok: true }, telegram: { ok: false, error: "chat not found" } } })).toBe(
      "Sent by ntfy · Telegram failed: chat not found"
    );
  });

  it("shows today's time alone, and an older one's date", () => {
    const now = new Date(2026, 11, 29, 18, 0);
    expect(noticeTime(new Date(2026, 11, 29, 10, 5).toISOString(), now)).toBe("10:05");
    expect(noticeTime(new Date(2026, 11, 27, 10, 5).toISOString(), now)).toBe("27 Dec 10:05");
  });
});

describe("an alert on a line Drawing (#166)", () => {
  const T0 = 1_767_000_000;
  const trend = newDrawing("AAPL", "trend", [
    { time: T0, price: 100 },
    { time: T0 + 3600, price: 110 },
  ]);
  const onLine: PriceAlert = one(alert, { price: 120, target: { kind: "drawing", drawingId: trend.id }, line: { tool: "trend", level: 120.5 } });

  it("reads the line where the server does: a trend line carried on, a ray one way only", () => {
    expect(lineLevelAt(trend, T0 + 7200)).toBeCloseTo(120);
    expect(lineLevelAt({ ...trend, tool: "ray" }, T0 - 1)).toBeNull();
    expect(lineLevelAt({ tool: "hray", points: [{ time: T0, price: 50 }] }, T0 + 1)).toBe(50);
    expect(lineLevelAt({ tool: "hray", points: [{ time: T0, price: 50 }] }, T0 - 1)).toBeNull();
    expect(lineLevelAt({ ...trend, tool: "rect" }, T0)).toBeNull();
  });

  it("goes only on a line", () => {
    expect(canCarryAlert(trend)).toBe(true);
    expect(canCarryAlert({ tool: "vline" })).toBe(false);
    expect(canCarryAlert({ tool: "fib" })).toBe(false);
  });

  it("starts as crossing the line, named by its Drawing", () => {
    expect(newLineAlertInput(trend, "1h", T0 + 7200)).toMatchObject({
      symbol: "AAPL",
      conditions: [{ condition: "crossing", price: 120, target: { kind: "drawing", drawingId: trend.id } }],
      firing: "once",
      interval: "1h",
    });
  });

  it("reads as its line and where the line is now, or that its Drawing is gone", () => {
    expect(describeAlert(onLine)).toBe("Crossing Trend line, now 120.50 · once · core");
    expect(describeAlert(one(onLine, { line: null }))).toBe("Crossing a Drawing that's gone · once · core");
  });

  it("isn't a price line on the chart: its Drawing is marked instead", () => {
    const paused = { ...one(onLine, { target: { kind: "drawing" as const, drawingId: "other" } }), id: "a-2", status: "paused" as const };
    expect(chartAlertLines([alert, onLine]).map((l) => l.alertId)).toEqual([alert.id]);
    expect([...activeLineAlerts([alert, onLine, paused])]).toEqual([trend.id]);
    expect(alertsOnDrawing([alert, onLine, paused], trend.id)).toEqual([onLine]);
  });

  it("needs no price of its own, and keeps its Drawing when edited", () => {
    expect(alertDraftProblem(one(inputOf(onLine), { price: Number.NaN }), false)).toBeNull();
    expect(inputOf(onLine).conditions).toEqual([{ condition: "crossing", price: 120, target: { kind: "drawing", drawingId: trend.id } }]);
    expect("target" in inputOf(alert).conditions[0]).toBe(false);
  });
});

describe("an alert on an Indicator (#171)", () => {
  const sma = (length: number) => ({ indicator: "sma", params: { length }, output: "sma" });
  const line = { key: "c1:sma", copyId: "c1", ref: sma(20), label: "SMA 20", last: 101.237 };
  const cross: PriceAlert = {
    ...one(alert, {
      condition: "crossing-up",
      price: 0,
      target: { kind: "indicator", of: sma(20), against: sma(50) },
      indicator: { of: "SMA 20", against: "SMA 50", paused: null },
    }),
    interval: "1D",
  };

  it("starts as the price crossing a line over the price, or a pane line crossing a level at its last value", () => {
    expect(newIndicatorAlertInput("AAPL", line, true, "1h")).toMatchObject({ interval: "1h", conditions: [{ price: 0, target: { kind: "indicator", of: "price", against: sma(20) } }] });
    expect(newIndicatorAlertInput("AAPL", line, false, "1h")).toMatchObject({ conditions: [{ price: 101.24, target: { kind: "indicator", of: sma(20), against: "level" } }] });
    // With the chart's EXT on, in every session, so it is calculated on the bars that chart shows.
    expect(newIndicatorAlertInput("AAPL", line, true, "5m", true).sessions).toEqual(["overnight", "early", "core", "late"]);
    expect(newIndicatorAlertInput("AAPL", line, true, "5m").sessions).toEqual(["core"]);
  });

  it("reads as its lines, its Bar Interval, firing and sessions", () => {
    expect(describeAlert(cross)).toBe("SMA 20 crossing up SMA 50 (1D bars) · once · core");
    const onLevel = one(cross, { price: 70, target: { kind: "indicator" as const, of: sma(14), against: "level" as const }, indicator: { of: "RSI 14", against: null, paused: null } });
    expect(describeAlert({ ...onLevel, firing: "once-per-bar" })).toBe("RSI 14 crossing up 70.00 (1D bars) · once per bar · core");
  });

  it("isn't on a Drawing, nor a price line on the chart", () => {
    expect(alertsOnDrawing([cross], "c1")).toEqual([]);
    expect(activeLineAlerts([cross])).toEqual(new Set());
    expect(chartAlertLines([cross])).toEqual([]);
  });

  it("needs a line, two different ones, and a level that is a number", () => {
    expect(alertDraftProblem(inputOf(cross), false)).toBeNull();
    expect(alertDraftProblem(one(inputOf(cross), { target: { kind: "indicator", of: sma(20), against: sma(20) } }), false)).toBe("Pick two different lines.");
    expect(alertDraftProblem(one(inputOf(cross), { target: { kind: "indicator", of: "price", against: "level" } }), false)).toBe("Pick an Indicator's line for the alert.");
    expect(alertDraftProblem(one(inputOf(cross), { price: Number.NaN, target: { kind: "indicator", of: sma(20), against: "level" } }), false)).toBe("Enter a level.");
    expect(alertDraftProblem(one(inputOf(cross), { price: -1.5, target: { kind: "indicator", of: sma(20), against: "level" } }), false)).toBeNull();
  });
});

describe("an edited alert's lines (#180)", () => {
  const sma: IndicatorInfo = {
    key: "sma",
    name: "Simple Moving Average",
    shortName: "SMA",
    placement: "price",
    parameters: [{ key: "length", label: "Length", type: "integer", default: 20, min: 1 }],
    outputs: [{ key: "sma", label: "SMA", kind: "line", color: "#ffd966" }],
  };
  const macd: IndicatorInfo = {
    key: "macd",
    name: "MACD",
    shortName: "MACD",
    placement: "pane",
    parameters: [
      { key: "fast", label: "Fast length", type: "integer", default: 12, lessThan: "slow" },
      { key: "slow", label: "Slow length", type: "integer", default: 26 },
    ],
    outputs: [
      { key: "macd", label: "MACD", kind: "line", color: "#ff9900" },
      { key: "signal", label: "Signal", kind: "line", color: "#4fc3f7" },
    ],
  };

  it("are picked from every registered Indicator's outputs, named as the legend names them", () => {
    expect(indicatorLineOptions([sma, macd]).map((o) => [o.key, o.label])).toEqual([
      ["sma|sma", "SMA"],
      ["macd|macd", "MACD MACD"],
      ["macd|signal", "MACD Signal"],
    ]);
    expect(lineOptionKey({ indicator: "example:momentum", params: {}, output: "value" })).toBe("example:momentum|value");
  });

  it("can't be saved with parameters their Indicator refuses, said as the server says it", () => {
    const of = { indicator: "sma", params: { length: 0 }, output: "sma" };
    expect(indicatorParamsProblem({ kind: "indicator", of, against: "level" }, [sma, macd])).toBe("Simple Moving Average: Length must be 1 or more.");
    const against = { indicator: "macd", params: { fast: 30, slow: 26 }, output: "signal" };
    expect(indicatorParamsProblem({ kind: "indicator", of: "price", against }, [sma, macd])).toBe("MACD: Fast length must be less than Slow length.");
    // One on an Indicator that isn't listed now is the server's to check.
    expect(indicatorParamsProblem({ kind: "indicator", of: { indicator: "example:momentum", params: { length: -1 }, output: "value" }, against: "level" }, [sma])).toBeNull();
  });
});

describe("an alert's expiry (#198)", () => {
  // 2027-01-15 ends at 05:00 UTC on the 16th, midnight in New York (EST).
  const friday = new Date("2027-01-15T15:00:00Z");

  it("is past from midnight New York time after its day", () => {
    expect(isPastExpiry("2027-01-15", new Date("2027-01-16T04:59:00Z"))).toBe(false);
    expect(isPastExpiry("2027-01-15", new Date("2027-01-16T05:00:00Z"))).toBe(true);
    expect(isPastExpiry(undefined, friday)).toBe(false);
  });

  it("is none or a date from today on, though the one it was saved with may stay", () => {
    expect(expiryProblem(undefined, undefined, friday)).toBeNull();
    expect(expiryProblem("2027-01-15", undefined, friday)).toBeNull();
    expect(expiryProblem("2027-01-14", undefined, friday)).toMatch(/from today on/);
    expect(expiryProblem("2027-01-14", "2027-01-14", friday)).toBeNull();
    expect(alertDraftProblem({ ...alert, expiresOn: "2027-01-14" }, false, undefined, friday)).toMatch(/from today on/);
  });

  it("is sent with the alert, an expired one as active with its date, and an empty one as none", () => {
    expect(inputOf({ ...alert, status: "expired", expiresOn: "2020-01-15" })).toMatchObject({ status: "active", expiresOn: "2020-01-15" });
    expect("expiresOn" in sentInput({ ...alert, expiresOn: "" }, false)).toBe(false);
    expect(describeAlert({ ...alert, expiresOn: "2027-01-15" })).toBe("Crossing 200.00 · once · core · until 15 Jan 2027");
  });

  it("draws no line for an expired alert", () => {
    expect(chartAlertLines([{ ...alert, status: "expired", expiresOn: "2020-01-15" }])).toEqual([]);
  });
});

describe("an alert of several conditions (#200)", () => {
  const sma = (length: number) => ({ indicator: "sma", params: { length }, output: "sma" });
  const rsi = { indicator: "rsi", params: { length: 14 }, output: "rsi" };
  const T0 = 1_767_000_000;
  const hline = newDrawing("AAPL", "hline", [{ time: T0, price: 150 }]);
  const several: PriceAlert = {
    ...alert,
    interval: "1D",
    conditions: [
      { condition: "greater-than", price: 0, target: { kind: "indicator", of: "price", against: sma(200) }, indicator: { of: null, against: "SMA 200", paused: null } },
      { condition: "less-than", price: 30, target: { kind: "indicator", of: rsi, against: "level" }, indicator: { of: "RSI 14", against: null, paused: "paused: the example Plugin is switched off" } },
      { condition: "greater-than", price: 180 },
      { condition: "crossing-up", price: 150, target: { kind: "drawing", drawingId: hline.id }, line: { tool: "hline", level: 150 } },
    ],
  };

  it("reads as every condition joined with and, on its Bar Interval's bars", () => {
    expect(describeAlert(several)).toBe(
      "Price greater than SMA 200 and RSI 14 less than 30.00 and Price greater than 180.00 and Price crossing up Horizontal line, now 150.00 (1D bars) · once · core"
    );
    const twoPrices = { ...alert, conditions: [alert.conditions[0], { condition: "less-than" as const, price: 250 }] };
    expect(describeAlert({ ...twoPrices, firing: "once-per-bar" })).toBe("Price crossing 200.00 and Price less than 250.00 (5m bars) · once per bar · core");
  });

  it("draws a line for each of its prices, marks its Drawing, and says why one of its Indicators waits", () => {
    expect(chartAlertLines([several])).toEqual([{ key: "a-1:2", alertId: "a-1", price: 180 }]);
    expect([...activeLineAlerts([several])]).toEqual([hline.id]);
    expect(alertsOnDrawing([several], hline.id)).toEqual([several]);
    expect(alertWaiting(several)).toBe("paused: the example Plugin is switched off");
    expect(alertWaiting(alert)).toBeNull();
  });

  it("is sent as its conditions' own fields", () => {
    expect(inputOf(several).conditions).toEqual([
      { condition: "greater-than", price: 0, target: { kind: "indicator", of: "price", against: sma(200) } },
      { condition: "less-than", price: 30, target: { kind: "indicator", of: rsi, against: "level" } },
      { condition: "greater-than", price: 180 },
      { condition: "crossing-up", price: 150, target: { kind: "drawing", drawingId: hline.id } },
    ]);
  });

  it(`takes up to ${ALERT_CONDITIONS_MAX} conditions, at least one, and says which one is wrong`, () => {
    const input = inputOf(several);
    expect(alertDraftProblem(input, false)).toBeNull();
    expect(alertDraftProblem({ ...input, conditions: [...input.conditions, { condition: "less-than", price: 1 }] }, false)).toBeNull();
    const six = { ...input, conditions: [...input.conditions, { condition: "less-than" as const, price: 1 }, { condition: "less-than" as const, price: 2 }] };
    expect(alertDraftProblem(six, false)).toBe("An alert joins at most 5 conditions.");
    expect(addConditionProblem(six.conditions.slice(0, 5))).toBe("An alert joins at most 5 conditions.");
    expect(addConditionProblem(input.conditions)).toBeNull();
    expect(alertDraftProblem({ ...input, conditions: [] }, false)).toBe("Add a condition.");
    const bad = { ...input, conditions: [input.conditions[0], { condition: "less-than" as const, price: Number.NaN }] };
    expect(alertDraftProblem(bad, false)).toBe("Condition 2: Enter a price above 0.");
  });

  it("takes a price of 0 or less on a Spread (#211), whose value may be, but never on a ticker", () => {
    const at = (symbol: string, price: number) => ({ ...newAlertInput(symbol, price, "1D") });
    expect(alertDraftProblem(at("AAPL - MSFT", -150), false)).toBeNull();
    expect(alertDraftProblem(at("AAPL - MSFT", 0), false)).toBeNull();
    expect(alertDraftProblem(at("AAPL - MSFT", Number.NaN), false)).toBe("Enter a price.");
    expect(alertDraftProblem(at("AAPL", -150), false)).toBe("Enter a price above 0.");
  });
});

describe("a line read from another line (#209)", () => {
  const rsi = { indicator: "rsi", params: { length: 14 }, output: "rsi" };
  const smaOfRsi = { indicator: "sma", params: { length: 9 }, output: "sma", source: rsi };

  it("is the same line only as one read from the same line, and an option of its own", () => {
    expect(sameLine(smaOfRsi, { ...smaOfRsi, source: { ...rsi } })).toBe(true);
    expect(sameLine(smaOfRsi, { ...smaOfRsi, source: { ...rsi, params: { length: 7 } } })).toBe(false);
    expect(sameLine(smaOfRsi, { indicator: "sma", params: { length: 9 }, output: "sma" })).toBe(false);
    expect(lineOptionKey(smaOfRsi)).toBe("sma|sma|rsi|rsi");
  });
});
