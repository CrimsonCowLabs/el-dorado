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
  type PriceAlert,
} from "./priceAlerts";

// Price Alerts (#165) on the web app's side: how one reads, starts and is checked before it's sent.
const alert: PriceAlert = {
  ...newAlertInput("AAPL", 200, "5m"),
  id: "a-1",
  createdAt: "2026-12-29T15:00:00.000Z",
  updatedAt: "2026-12-29T15:00:00.000Z",
  triggeredAt: null,
  lastFiredAt: null,
  allHours: false,
};

describe("a new alert", () => {
  it("crosses the price picked, once, in regular hours, at the chart's Bar Interval", () => {
    expect(newAlertInput("AAPL", 201.23456, "1h")).toEqual({
      symbol: "AAPL",
      condition: "crossing",
      price: 201.23,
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
    expect(describeAlert(alert)).toBe("Crossing 200.00 · once · regular hours");
    expect(describeAlert({ ...alert, condition: "crossing-up", firing: "once-per-bar", sessions: ["early", "core"] })).toBe(
      "Crossing up 200.00 · once per bar (5m) · pre-market, regular hours"
    );
    expect(describeAlert({ ...alert, sessions: ["overnight", "early", "core", "late"] })).toMatch(/all sessions$/);
    expect(describeAlert({ ...alert, allHours: true })).toMatch(/all hours$/);
  });
});

describe("an alert's draft", () => {
  it("needs a price above 0 and, for a stock, a Market Session", () => {
    expect(alertDraftProblem(alert, false)).toBeNull();
    expect(alertDraftProblem({ ...alert, price: Number.NaN }, false)).toMatch(/price/);
    expect(alertDraftProblem({ ...alert, price: 0 }, false)).toMatch(/price/);
    expect(alertDraftProblem({ ...alert, sessions: [] }, false)).toMatch(/Market Session/);
    expect(alertDraftProblem({ ...alert, sessions: [] }, true)).toBeNull();
  });

  it("is sent with a session for crypto, which is watched at all hours anyway, and its note trimmed", () => {
    expect(sentInput({ ...alert, sessions: [], note: " take profit " }, true)).toMatchObject({ sessions: ["core"], note: "take profit" });
  });
});

describe("chartAlertLines", () => {
  it("draws only the active alerts", () => {
    const paused = { ...alert, id: "a-2", status: "paused" as const };
    const triggered = { ...alert, id: "a-3", status: "triggered" as const };
    expect(chartAlertLines([alert, paused, triggered]).map((a) => a.id)).toEqual(["a-1"]);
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
