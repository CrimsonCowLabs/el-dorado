import { describe, expect, it } from "vitest";
import {
  barStartAt,
  ALERT_CONDITIONS_MAX,
  alertInputOf as alertInputOfList,
  alertInputProblem as alertInputProblemOfList,
  alertMessage as alertMessageOfList,
  alertShownStatus,
  isAlertExpired,
  barKey,
  barKeyOfBar,
  checkAlert as checkConditionList,
  isDelayed,
  NO_ALERT_STATE,
  quoteTimeMs,
  REAL_TIME_WITHIN_MS,
  sourceLabel,
  type AlertFire,
  type AlertLine,
  type AlertQuote,
  type AlertState,
} from "./alerts.js";
import { listed, type OneConditionAlert } from "./alerts.testSupport.js";

// Most of these tests write an alert of one condition with its fields on the alert itself, and
// check it as it is kept, a condition list of that one (#199).
type PriceAlertInput = OneConditionAlert;
const checkAlert = (a: OneConditionAlert, q: AlertQuote | null, state: AlertState, now: number, allHours: boolean, line?: AlertLine) =>
  checkConditionList(listed(a), q, state, now, allHours, [{ kind: "price", line }]);
const alertMessage = (a: OneConditionAlert, fire: AlertFire) => alertMessageOfList(listed(a), fire);
const alertInputOf = (a: OneConditionAlert) => {
  const { conditions, ...kept } = alertInputOfList(listed(a));
  return { ...kept, ...conditions[0] };
};
/** The problem with an alert of one condition, written loosely (any field may be the wrong shape). */
const alertInputProblem = (a: object) => {
  const { condition, price, target, ...rest } = a as Record<string, unknown>;
  return alertInputProblemOfList({ ...rest, conditions: [{ condition, price, ...(target !== undefined && { target }) }] });
};

// The checker (#165): an alert, a quote, the time and what the last check saw in, fire or not out.
// December is EST, UTC-5: core 09:30-16:00 ET is 14:30-21:00 UTC.
const at = (iso: string) => Date.parse(iso);
const CORE = at("2026-12-29T15:00:00Z"); // Tuesday 10:00 ET
const EARLY = at("2026-12-29T13:00:00Z"); // 08:00 ET
const LATE = at("2026-12-29T22:00:00Z"); // 17:00 ET
const SATURDAY = at("2027-01-02T15:00:00Z");

const alert: PriceAlertInput = {
  symbol: "AAPL",
  condition: "crossing",
  price: 200,
  firing: "once",
  interval: "1D",
  sessions: ["core"],
  note: "",
  status: "active",
};
const quote = (price: number, time: number | null = null, source = "nasdaq"): AlertQuote => ({ price, source, time });

/** Runs the checker over prices in turn, `stepMs` apart from `start`, and returns which fired. */
function run(a: PriceAlertInput, prices: number[], start = CORE, stepMs = 60_000, allHours = false) {
  let state: AlertState = NO_ALERT_STATE;
  return prices.map((p, i) => {
    const check = checkAlert(a, quote(p), state, start + i * stepMs, allHours);
    if (check.kind !== "skip") state = check.state;
    return check.kind === "fire";
  });
}

describe("checkAlert's conditions", () => {
  it("fires a crossing when the price goes through the level either way, never on the first price", () => {
    expect(run(alert, [199, 201])).toEqual([false, true]);
    expect(run(alert, [201, 199])).toEqual([false, true]);
    expect(run(alert, [201])).toEqual([false]);
    expect(run(alert, [199, 199.5, 199.9])).toEqual([false, false, false]);
  });

  it("counts reaching the level as crossing it", () => {
    expect(run(alert, [199, 200])).toEqual([false, true]);
  });

  it("fires crossing up and crossing down only their way", () => {
    expect(run({ ...alert, condition: "crossing-up" }, [199, 201, 199])).toEqual([false, true, false]);
    expect(run({ ...alert, condition: "crossing-down" }, [199, 201, 199])).toEqual([false, false, true]);
  });

  it("fires greater than and less than on the price itself", () => {
    expect(run({ ...alert, condition: "greater-than" }, [201])).toEqual([true]);
    expect(run({ ...alert, condition: "greater-than" }, [200])).toEqual([false]);
    expect(run({ ...alert, condition: "less-than" }, [199])).toEqual([true]);
  });

  it("skips a missing quote and changes nothing", () => {
    expect(checkAlert(alert, null, NO_ALERT_STATE, CORE, false)).toEqual({ kind: "skip" });
  });
});

describe("checkAlert's firing", () => {
  it("reports the fire with the price, source and whether it was real-time", () => {
    const check = checkAlert(alert, quote(201, CORE - 1000, "plugin:tastytrade"), { lastFiredBar: null, conditions: [{ lastPrice: 199 }] }, CORE, false);
    expect(check).toEqual({
      kind: "fire",
      state: { lastFiredBar: null, conditions: [{ lastPrice: 201 }] },
      fire: { price: 201, source: "plugin:tastytrade", delayed: false, at: CORE },
    });
  });

  it("fires a once-per-bar alert at most once in a bar of its Bar Interval", () => {
    const perBar = { ...alert, condition: "greater-than" as const, firing: "once-per-bar" as const, interval: "5m" as const };
    // A minute apart: five checks span two 5m bars (15:00-15:05 and 15:05-15:10 UTC).
    expect(run(perBar, [201, 202, 203, 204, 205, 206])).toEqual([true, false, false, false, false, true]);
  });

  it("fires a once-per-bar crossing again in a later bar, not twice in one", () => {
    const perBar = { ...alert, firing: "once-per-bar" as const, interval: "1h" as const };
    // 10:00, 10:10 and 10:20 ET are in one 1h bar (09:30-10:30): the cross back down at 10:20
    // doesn't fire again. 10:30 starts the next bar, where the cross up fires.
    expect(run(perBar, [199, 201, 199, 201], CORE, 10 * 60_000)).toEqual([false, true, false, true]);
  });
});

describe("checkAlert's Market Sessions", () => {
  it("doesn't fire a core stock alert on an extended-hours price", () => {
    const above = { ...alert, condition: "greater-than" as const };
    expect(checkAlert(above, quote(250), NO_ALERT_STATE, EARLY, false)).toEqual({ kind: "skip" });
    expect(checkAlert(above, quote(250), NO_ALERT_STATE, LATE, false)).toEqual({ kind: "skip" });
    expect(checkAlert(above, quote(250), NO_ALERT_STATE, SATURDAY, false)).toEqual({ kind: "skip" });
    expect(checkAlert(above, quote(250), NO_ALERT_STATE, CORE, false).kind).toBe("fire");
  });

  it("reads the session at the price's own time, so an early-session price seen after the open is skipped", () => {
    const above = { ...alert, condition: "greater-than" as const };
    expect(checkAlert(above, quote(250, EARLY), NO_ALERT_STATE, CORE, false)).toEqual({ kind: "skip" });
  });

  it("doesn't fire a core alert after hours on the regular-hours close a source still quotes", () => {
    const above = { ...alert, condition: "greater-than" as const };
    expect(checkAlert(above, quote(250, CORE), NO_ALERT_STATE, LATE, false)).toEqual({ kind: "skip" });
  });

  it("fires an extended-hours alert in the sessions it names", () => {
    const above = { ...alert, condition: "greater-than" as const, sessions: ["early" as const, "core" as const, "late" as const] };
    expect(checkAlert(above, quote(250), NO_ALERT_STATE, EARLY, false).kind).toBe("fire");
    expect(checkAlert(above, quote(250), NO_ALERT_STATE, LATE, false).kind).toBe("fire");
  });

  it("doesn't measure a crossing from a price in a session it doesn't watch", () => {
    // 199 at 08:00 ET is skipped, so 201 at the open is the first price watched and crosses nothing.
    let state = NO_ALERT_STATE;
    const early = checkAlert(alert, quote(199), state, EARLY, false);
    expect(early.kind).toBe("skip");
    const open = checkAlert(alert, quote(201), state, CORE, false);
    expect(open.kind).toBe("watch");
    if (open.kind === "watch") state = open.state;
    expect(state.conditions[0].lastPrice).toBe(201);
  });

  it("watches crypto at all hours", () => {
    const above = { ...alert, symbol: "BTC", condition: "greater-than" as const };
    expect(checkAlert(above, quote(250), NO_ALERT_STATE, SATURDAY, true).kind).toBe("fire");
  });
});

describe("real-time or delayed", () => {
  it("is delayed when the price is older than the check by more than a few minutes", () => {
    expect(isDelayed(quote(1, CORE - 15 * 60_000), CORE)).toBe(true);
    expect(isDelayed(quote(1, CORE - REAL_TIME_WITHIN_MS + 1000), CORE)).toBe(false);
  });

  it("is real-time when the source doesn't say when, unless the source always delays", () => {
    expect(isDelayed(quote(1, null, "nasdaq"), CORE)).toBe(false);
    expect(isDelayed(quote(1, null, "stooq"), CORE)).toBe(true);
  });

  it("reads a provider's seconds and a Plugin's milliseconds alike", () => {
    expect(quoteTimeMs(1_767_020_400)).toBe(1_767_020_400_000);
    expect(quoteTimeMs(1_767_020_400_000)).toBe(1_767_020_400_000);
    expect(quoteTimeMs(null)).toBeNull();
  });
});

describe("barKey", () => {
  it("puts 1h stock bars on the session's open and crypto's on the clock", () => {
    expect(barKey("1h", at("2026-12-29T15:20:00Z"), false)).toBe(barKey("1h", at("2026-12-29T14:30:00Z"), false));
    expect(barKey("1h", at("2026-12-29T15:20:00Z"), false)).not.toBe(barKey("1h", at("2026-12-29T15:40:00Z"), false));
    expect(barKey("1h", at("2026-12-29T15:20:00Z"), true)).toBe(barKey("1h", at("2026-12-29T15:00:00Z"), true));
  });

  it("dates a stock's overnight evening to the next trading day", () => {
    // 22:00 ET on Tuesday is Wednesday's overnight session.
    expect(barKey("1D", at("2026-12-30T03:00:00Z"), false)).toBe("1D:2026-12-30");
    expect(barKey("1D", at("2026-12-30T03:00:00Z"), true)).toBe("1D:2026-12-30");
    expect(barKey("1D", at("2026-12-29T23:00:00Z"), true)).toBe("1D:2026-12-29");
  });

  it("starts a week on Monday and a month on the 1st", () => {
    expect(barKey("1W", at("2026-12-31T15:00:00Z"), false)).toBe("1W:2026-12-28");
    expect(barKey("1M", at("2026-12-31T15:00:00Z"), false)).toBe("1M:2026-12");
  });
});

describe("barKey at a custom Bar Interval (#207)", () => {
  it("counts a stock's 2h bars from the session's open, as the chart's are", () => {
    // 09:30 ET is 14:30 UTC: 2h bars from 09:30, 11:30, 13:30 and 15:30 ET.
    expect(barKey("2h", at("2026-12-29T16:20:00Z"), false)).toBe("2h:" + at("2026-12-29T14:30:00Z") / 1000);
    expect(barKey("2h", at("2026-12-29T16:40:00Z"), false)).toBe("2h:" + at("2026-12-29T16:30:00Z") / 1000);
    expect(barKey("2h", at("2026-12-29T16:40:00Z"), true)).toBe("2h:" + at("2026-12-29T16:00:00Z") / 1000);
  });

  it("puts a stock's 2D bar on pairs of the year's trading days, and 2W on ISO weeks", () => {
    expect(barKey("2D", at("2026-01-05T15:00:00Z"), false)).toBe("2D:2026-01-02");
    expect(barKeyOfBar("2D", at("2026-01-02T00:00:00Z") / 1000, false)).toBe("2D:2026-01-02");
    expect(barKey("2W", at("2026-01-08T15:00:00Z"), false)).toBe("2W:2025-12-29");
    expect(new Date(barStartAt("2W", at("2026-01-08T15:00:00Z"), false)).toISOString()).toBe("2025-12-29T00:00:00.000Z");
  });
});

describe("barStartAt", () => {
  it("is where the bar a time falls in starts, as the chart times its bars", () => {
    const at = Date.parse("2026-12-30T15:07:30Z"); // a Wednesday, 10:07 ET
    expect(new Date(barStartAt("5m", at, false)).toISOString()).toBe("2026-12-30T15:05:00.000Z");
    expect(new Date(barStartAt("1h", at, false)).toISOString()).toBe("2026-12-30T14:30:00.000Z");
    expect(new Date(barStartAt("1D", at, false)).toISOString()).toBe("2026-12-30T00:00:00.000Z");
    expect(new Date(barStartAt("1W", at, false)).toISOString()).toBe("2026-12-28T00:00:00.000Z");
    expect(new Date(barStartAt("1M", at, false)).toISOString()).toBe("2026-12-01T00:00:00.000Z");
  });
});

describe("the message", () => {
  it("names the Market Data Source and whether the price was real-time or delayed", () => {
    const fire = { price: 201.5, source: "nasdaq", delayed: false, at: CORE };
    expect(alertMessage(alert, fire)).toBe("AAPL crossed 200.00: 201.50 from Nasdaq, real-time.");
    expect(alertMessage({ ...alert, condition: "crossing-up", note: "Take profit" }, { ...fire, source: "plugin:tastytrade", delayed: true })).toBe(
      "AAPL crossed up through 200.00: 201.50 from tastytrade, delayed. Take profit"
    );
  });

  it("names the built-in sources as people know them", () => {
    expect(sourceLabel("yahoo-chart")).toBe("Yahoo");
    expect(sourceLabel("binance")).toBe("Binance");
  });
});

describe("alertInputProblem", () => {
  it("accepts an alert and names what is wrong with one that isn't", () => {
    expect(alertInputProblem(alert)).toBeNull();
    expect(alertInputProblem({ ...alert, symbol: "aapl" })).toMatch(/symbol/);
    expect(alertInputProblem({ ...alert, price: -1 })).toMatch(/price/);
    expect(alertInputProblem({ ...alert, condition: "touching" })).toMatch(/condition/);
    expect(alertInputProblem({ ...alert, sessions: [] })).toMatch(/at least one/);
    expect(alertInputProblem({ ...alert, sessions: ["closed"] })).toMatch(/Sessions/);
    expect(alertInputProblem({ ...alert, interval: "13h" })).toMatch(/Bar Interval/);
    expect(alertInputProblem({ ...alert, interval: "2h" })).toBeNull();
    expect(alertInputProblem({ ...alert, interval: "120m" })).toMatch(/Bar Interval/);
    expect(alertInputProblem({ ...alert, note: "x".repeat(201) })).toMatch(/note/);
  });
});

describe("checkAlert on a line Drawing (#166)", () => {
  // A rising trend line: 100 at the open of 29 December, 10 higher each hour after.
  const OPEN = at("2026-12-29T14:30:00Z");
  const HOUR = 3_600_000;
  const rising = { levelAt: (t: number) => 100 + (10 * (t - OPEN)) / HOUR, key: "trend:a", name: "trend line" };
  const onLine: PriceAlertInput = { ...alert, condition: "crossing-up", target: { kind: "drawing", drawingId: "d-1" } };

  /** Checks prices at the given instants against `line`, and returns which fired. */
  function runLine(prices: Array<[number, number]>, line = rising, a = onLine) {
    let state: AlertState = NO_ALERT_STATE;
    return prices.map(([time, price]) => {
      const check = checkAlert(a, quote(price), state, time, false, line);
      if (check.kind !== "skip") state = check.state;
      return check.kind === "fire";
    });
  }

  it("fires when the price crosses the line where it is now, not where it started", () => {
    // Two hours on, the line is at 120. A rise from 102 to 106 crosses where it started (100)
    // and doesn't fire; a rise from 118 to 121 crosses where it is now and does.
    const later = OPEN + 2 * HOUR;
    expect(runLine([[later, 102], [later + 10_000, 106]])).toEqual([false, false]);
    expect(runLine([[later, 118], [later + 10_000, 121]])).toEqual([false, true]);
  });

  it("fires when the line rises through a price that stays put", () => {
    // 110.5 is above the line at the first hour (110) and below it 6 minutes later (111).
    const crossingDown = { ...onLine, condition: "crossing-down" as const };
    expect(runLine([[OPEN + HOUR, 110.5], [OPEN + HOUR + 6 * 60_000, 110.5]], rising, crossingDown)).toEqual([false, true]);
  });

  it("reads the line at the time the price was made", () => {
    const madeAt = OPEN + HOUR;
    const check = checkAlert({ ...onLine, condition: "greater-than" }, quote(115, madeAt), NO_ALERT_STATE, madeAt + 60_000, false, rising);
    expect(check.kind).toBe("fire");
    if (check.kind === "fire") expect(check.fire).toMatchObject({ price: 115, level: 110, line: "trend line" });
  });

  it("starts watching afresh when the line is moved, so a move never fires it", () => {
    const at1 = OPEN + HOUR;
    let check = checkAlert(onLine, quote(115), NO_ALERT_STATE, at1, false, rising);
    expect(check.kind).toBe("watch");
    if (check.kind === "skip") return;
    // Moved above the price, then the price rises through where it was: no crossing is measured
    // across the move.
    const moved = { levelAt: () => 130, key: "trend:b", name: "trend line" };
    check = checkAlert(onLine, quote(116), check.state, at1 + 10_000, false, moved);
    expect(check.kind).toBe("watch");
    if (check.kind === "skip") return;
    expect(checkAlert(onLine, quote(131), check.state, at1 + 20_000, false, moved).kind).toBe("fire");
  });

  it("skips where the line has no level, as before a ray starts", () => {
    const ray = { levelAt: () => null, key: "ray:a", name: "ray" };
    expect(checkAlert(onLine, quote(150), NO_ALERT_STATE, CORE, false, ray)).toEqual({ kind: "skip" });
  });

  it("names the line and its level in the message", () => {
    const fire = { price: 121.5, source: "nasdaq", delayed: false, at: CORE, level: 120.04, line: "trend line" };
    expect(alertMessage(onLine, fire)).toBe("AAPL crossed up through its trend line at 120.04: 121.50 from Nasdaq, real-time.");
  });

  it("takes an alert on a Drawing with no price of its own", () => {
    const { price: _price, ...noPrice } = onLine;
    expect(alertInputProblem(noPrice)).toBeNull();
    expect(alertInputProblem({ ...onLine, target: { kind: "drawing", drawingId: "" } })).toMatch(/Drawing/);
    expect(alertInputProblem({ ...onLine, target: { kind: "chart" } })).toMatch(/target/);
    // An alert on an Indicator (#171) names its lines.
    expect(alertInputProblem({ ...onLine, target: { kind: "indicator" } })).toMatch(/Indicator's line/);
  });
});

describe("alerts on an Indicator (#171)", () => {
  const sma = (length: number) => ({ indicator: "sma", params: { length }, output: "sma" });
  const onIndicator = { ...alert, price: 0, target: { kind: "indicator", of: sma(20), against: sma(50) } };

  it("takes the price or a line against a line or a level, and refuses the price against a level", () => {
    expect(alertInputProblem(onIndicator)).toBeNull();
    expect(alertInputProblem({ ...onIndicator, target: { kind: "indicator", of: "price", against: sma(20) } })).toBeNull();
    expect(alertInputProblem({ ...onIndicator, price: -0.5, target: { kind: "indicator", of: sma(20), against: "level" } })).toBeNull();
    expect(alertInputProblem({ ...onIndicator, price: "70", target: { kind: "indicator", of: sma(20), against: "level" } })).toMatch(/level/);
    expect(alertInputProblem({ ...onIndicator, target: { kind: "indicator", of: "price", against: "level" } })).toMatch(/plain Price Alert/);
    expect(alertInputProblem({ ...onIndicator, target: { kind: "indicator", of: { ...sma(20), indicator: "SMA" }, against: "level" } })).toMatch(/key/);
    expect(alertInputProblem({ ...onIndicator, target: { kind: "indicator", of: { ...sma(20), output: "" }, against: "level" } })).toMatch(/outputs/);
    expect(alertInputProblem({ ...onIndicator, target: { kind: "indicator", of: { ...sma(20), params: { length: "20" } }, against: "level" } })).toMatch(/numbers/);
  });

  it("keeps only the target's own fields, each line's parameters in key order", () => {
    const kept = alertInputOf({
      ...alert,
      target: { kind: "indicator", of: { indicator: "macd", params: { slow: 26, fast: 12 }, output: "macd", extra: 1 } as never, against: "level" },
    });
    expect(kept.target).toEqual({ kind: "indicator", of: { indicator: "macd", params: { fast: 12, slow: 26 }, output: "macd" }, against: "level" });
    expect(Object.keys((kept.target as { of: { params: object } }).of.params)).toEqual(["fast", "slow"]);
  });

  it("names the bar it fired on and the crossing line's value there", () => {
    const fire = { price: 101.5, source: "nasdaq", delayed: false, at: CORE, level: 100.25, line: "SMA 50", subject: "SMA 20", value: 100.3, barTime: Date.parse("2026-12-29T00:00:00Z") / 1000 };
    expect(alertMessage({ ...alert, condition: "crossing-up" }, fire)).toBe(
      "AAPL's SMA 20 crossed up through its SMA 50 at 100.25: SMA 20 100.30 on the 1D bar of 2026-12-29, price 101.50 from Nasdaq, real-time."
    );
    const onPrice = { price: 101.5, source: "nasdaq", delayed: true, at: CORE, level: 100.25, line: "SMA 20", value: 101.5, barTime: Date.parse("2026-12-29T15:05:00Z") / 1000 };
    expect(alertMessage({ ...alert, interval: "5m", note: "Go" }, onPrice)).toBe(
      "AAPL crossed its SMA 20 at 100.25 on the 5m bar of 2026-12-29 10:05 ET: 101.50 from Nasdaq, delayed. Go"
    );
  });

  it("keys a daily, weekly or monthly bar by its day, an intraday one by its start", () => {
    const day = Date.parse("2026-12-29T00:00:00Z") / 1000;
    expect(barKeyOfBar("1D", day, false)).toBe(barKey("1D", Date.parse("2026-12-29T15:00:00Z"), false));
    expect(barKeyOfBar("1W", Date.parse("2026-12-28T00:00:00Z") / 1000, false)).toBe(barKey("1W", Date.parse("2026-12-31T15:00:00Z"), false));
    expect(barKeyOfBar("1M", Date.parse("2026-12-01T00:00:00Z") / 1000, false)).toBe(barKey("1M", Date.parse("2026-12-31T15:00:00Z"), false));
    const fiveMinutes = Date.parse("2026-12-29T15:05:00Z") / 1000;
    expect(barKeyOfBar("5m", fiveMinutes, false)).toBe(barKey("5m", (fiveMinutes + 200) * 1000, false));
  });
});

describe("an alert's expiry (#198)", () => {
  // 2027-01-15 is a Friday; January is EST, UTC-5, so its New York midnight is 05:00 UTC on the 16th.
  const expiring = { ...alert, expiresOn: "2027-01-15" };

  it("is checked through the whole of its New York day, and expired from midnight New York time", () => {
    expect(isAlertExpired(expiring, at("2027-01-15T15:00:00Z"))).toBe(false);
    // 23:59 New York time on the 15th, though it is the 16th in UTC.
    expect(isAlertExpired(expiring, at("2027-01-16T04:59:00Z"))).toBe(false);
    expect(isAlertExpired(expiring, at("2027-01-16T05:00:00Z"))).toBe(true);
    expect(isAlertExpired(alert, at("2099-01-01T00:00:00Z"))).toBe(false);
  });

  it("shows an active or paused alert past it as expired, and a triggered one as triggered", () => {
    const after = at("2027-01-16T05:00:00Z");
    expect(alertShownStatus(expiring, at("2027-01-15T15:00:00Z"))).toBe("active");
    expect(alertShownStatus(expiring, after)).toBe("expired");
    expect(alertShownStatus({ ...expiring, status: "paused" }, after)).toBe("expired");
    expect(alertShownStatus({ ...expiring, status: "triggered" }, after)).toBe("triggered");
  });

  it("is a calendar date or none, and is kept apart from what the alert watches", () => {
    expect(alertInputProblem(expiring)).toBeNull();
    expect(alertInputProblem({ ...alert, expiresOn: null })).toBeNull();
    for (const bad of ["2027-02-30", "15/01/2027", "2027-01-15T00:00:00Z", 20270115, ""]) {
      expect(alertInputProblem({ ...alert, expiresOn: bad })).toMatch(/expiry/);
    }
    expect(alertInputOf(expiring).expiresOn).toBe("2027-01-15");
    expect("expiresOn" in alertInputOf(alert)).toBe(false);
  });
});

describe("an alert's condition list (#199)", () => {
  // Above 200 AND crossing up 210.
  const both = {
    ...listed({ ...alert, condition: "greater-than" }),
    conditions: [
      { condition: "greater-than" as const, price: 200 },
      { condition: "crossing-up" as const, price: 210 },
    ],
  };

  it("fires only when every condition holds", () => {
    const first = checkConditionList(both, quote(205), NO_ALERT_STATE, CORE, false);
    expect(first.kind).toBe("watch");
    if (first.kind === "skip") return;
    // 205 then 211: above 200, and crossing up 210, on the same check.
    expect(checkConditionList(both, quote(211), first.state, CORE + 60_000, false).kind).toBe("fire");
    // 211 then 212: still above 200, but nothing crosses 210.
    expect(checkConditionList(both, quote(212), { lastFiredBar: null, conditions: [{ lastPrice: 211 }, { lastPrice: 211 }] }, CORE, false).kind).toBe("watch");
    // 190 then 211 crosses up through 210, but the first condition is read as less-than 200 here.
    const below = { ...both, conditions: [{ condition: "less-than" as const, price: 200 }, both.conditions[1]] };
    expect(checkConditionList(below, quote(211), { lastFiredBar: null, conditions: [{ lastPrice: 190 }, { lastPrice: 190 }] }, CORE, false).kind).toBe("watch");
  });

  it("keeps each condition's own crossing memory", () => {
    const check = checkConditionList(both, quote(205), { lastFiredBar: null, conditions: [{ lastPrice: 150 }, { lastPrice: 190 }] }, CORE, false);
    // A crossing of several conditions also keeps the bar it last crossed in (#200): none here.
    expect(check).toEqual({ kind: "watch", state: { lastFiredBar: null, conditions: [{ lastPrice: 205 }, { lastPrice: 205, crossedInBar: null }] } });
    const onLine = {
      ...both,
      conditions: [{ condition: "greater-than" as const, price: 200 }, { condition: "crossing-up" as const, price: 0, target: { kind: "drawing" as const, drawingId: "d-1" } }],
    };
    const line = { levelAt: () => 210, key: "hline:a", name: "horizontal line" };
    const read = checkConditionList(onLine, quote(205), NO_ALERT_STATE, CORE, false, [{ kind: "price" }, { kind: "price", line }]);
    expect(read).toEqual({ kind: "watch", state: { lastFiredBar: null, conditions: [{ lastPrice: 205 }, { lastPrice: 205, lastLevel: 210, lineKey: "hline:a", crossedInBar: null }] } });
  });

  it("is skipped, remembering nothing, when one condition can't be read", () => {
    const onRay = { ...both, conditions: [both.conditions[0], { condition: "crossing-up" as const, price: 0, target: { kind: "drawing" as const, drawingId: "d-1" } }] };
    const ray = { levelAt: () => null, key: "ray:a", name: "ray" };
    expect(checkConditionList(onRay, quote(250), NO_ALERT_STATE, CORE, false, [{ kind: "price" }, { kind: "price", line: ray }])).toEqual({ kind: "skip" });
    // A condition with a target and nothing read for it is never checked on the price instead.
    expect(checkConditionList(onRay, quote(250), NO_ALERT_STATE, CORE, false, [{ kind: "price" }])).toEqual({ kind: "skip" });
  });

});

describe("multi-condition alerts (#200)", () => {
  // The price crossing up 210 AND above 200, then the price above 200 AND crossing up 210, on 5m bars.
  const perBar = { ...listed(alert), firing: "once-per-bar" as const, interval: "5m" as const };
  const crossAndLevel = {
    ...perBar,
    conditions: [
      { condition: "crossing-up" as const, price: 210 },
      { condition: "greater-than" as const, price: 205 },
    ],
  };
  // 15:00 UTC starts a 5m bar; 15:05 the next.
  const BAR = at("2026-12-29T15:00:00Z");

  /** Runs the checker over [price, at] pairs, as `run` does, and returns which fired. */
  function runAt(a: Parameters<typeof checkConditionList>[0], checks: Array<[number, number]>) {
    let state: AlertState = NO_ALERT_STATE;
    return checks.map(([p, t]) => {
      const check = checkConditionList(a, quote(p), state, t, false);
      if (check.kind !== "skip") state = check.state;
      return check.kind === "fire";
    });
  }

  it("counts a crossing for the rest of the bar it happens in, so a level that comes to hold later in that bar fires it", () => {
    // Up through 210 at 15:01 (the level 220 doesn't hold), then above 220 at 15:03: both in the 15:00 bar.
    const later = { ...crossAndLevel, conditions: [crossAndLevel.conditions[0], { condition: "greater-than" as const, price: 220 }] };
    expect(runAt(later, [[209, BAR], [211, BAR + 60_000], [221, BAR + 180_000]])).toEqual([false, false, true]);
  });

  it("doesn't count a crossing in a later bar", () => {
    const later = { ...crossAndLevel, conditions: [crossAndLevel.conditions[0], { condition: "greater-than" as const, price: 220 }] };
    // Up through 210 at 15:01; above 220 only at 15:06, in the next bar, with no new crossing.
    expect(runAt(later, [[209, BAR], [211, BAR + 60_000], [221, BAR + 360_000]])).toEqual([false, false, false]);
  });

  it("counts a level only while it holds", () => {
    // Above 205 at 15:00 (no cross yet), below it at 15:01, then up through 210 at 15:02: both hold only then.
    expect(runAt(crossAndLevel, [[206, BAR], [204, BAR + 60_000], [211, BAR + 120_000]])).toEqual([false, false, true]);
    const fallen = { ...crossAndLevel, conditions: [crossAndLevel.conditions[0], { condition: "less-than" as const, price: 200 }] };
    // Below 200 at 15:00, then crossing up 210 at 15:01: below 200 no longer holds when the cross happens.
    expect(runAt(fallen, [[199, BAR], [209, BAR + 30_000], [211, BAR + 60_000]])).toEqual([false, false, false]);
  });

  it("fires once in the bar the last condition comes to hold, and again in a later bar only when they all hold there", () => {
    expect(
      runAt(crossAndLevel, [
        [209, BAR],
        [211, BAR + 60_000], // crosses up and is above 205: fires
        [212, BAR + 120_000], // still in the bar: fired already
        [213, BAR + 360_000], // the next bar: above 205, but no cross in it
        [209, BAR + 400_000],
        [211, BAR + 420_000], // crosses again in that bar: fires
      ])
    ).toEqual([false, true, false, false, false, true]);
  });

  it("starts a crossing's bar afresh when its line moves", () => {
    const onLine = {
      ...crossAndLevel,
      conditions: [{ condition: "crossing-up" as const, price: 0, target: { kind: "drawing" as const, drawingId: "d-1" } }, { condition: "greater-than" as const, price: 220 }],
    };
    const line = { levelAt: () => 210, key: "hline:a", name: "horizontal line" };
    const moved = { ...line, key: "hline:b" };
    let check = checkConditionList(onLine, quote(209), NO_ALERT_STATE, BAR, false, [{ kind: "price", line }, { kind: "price" }]);
    if (check.kind === "skip") throw new Error("skipped");
    check = checkConditionList(onLine, quote(211), check.state, BAR + 60_000, false, [{ kind: "price", line }, { kind: "price" }]);
    if (check.kind === "skip") throw new Error("skipped");
    expect(check.state.conditions[0].crossedInBar).toBe(barKey("5m", BAR, false));
    // Moved, the cross before the move no longer counts.
    expect(checkConditionList(onLine, quote(221), check.state, BAR + 120_000, false, [{ kind: "price", line: moved }, { kind: "price" }]).kind).toBe("watch");
  });

  it("says what fired for every condition, and names every one in the message", () => {
    const onIndicator = {
      ...crossAndLevel,
      interval: "1D" as const,
      conditions: [
        { condition: "greater-than" as const, price: 0, target: { kind: "indicator" as const, of: "price" as const, against: { indicator: "sma", params: { length: 200 }, output: "sma" } } },
        { condition: "less-than" as const, price: 30, target: { kind: "indicator" as const, of: { indicator: "rsi", params: { length: 14 }, output: "rsi" }, against: "level" as const } },
        { condition: "crossing-up" as const, price: 180 },
      ],
    };
    const fire: AlertFire = {
      price: 181.2,
      source: "nasdaq",
      delayed: false,
      at: CORE,
      barTime: Date.parse("2026-12-29T00:00:00Z") / 1000,
      conditions: [{ level: 175, line: "SMA 200", value: 181.2, barTime: 0 }, { level: 30, subject: "RSI 14", value: 28.5, barTime: 0 }, {}],
    };
    expect(alertMessageOfList({ ...onIndicator, note: "Buy?" }, fire)).toBe(
      "AAPL: price is above its SMA 200 at 175.00 and RSI 14 at 28.50 is below 30.00 and price crossed up through 180.00 on the 1D bar of 2026-12-29: price 181.20 from Nasdaq, real-time. Buy?"
    );
    const check = checkConditionList(crossAndLevel, quote(211), { lastFiredBar: null, conditions: [{ lastPrice: 209 }, { lastPrice: 209 }] }, BAR, false);
    expect(check).toMatchObject({ kind: "fire", fire: { price: 211, conditions: [{}, {}] } });
    if (check.kind === "fire") expect("barTime" in check.fire).toBe(false);
  });

  it(`takes up to ${ALERT_CONDITIONS_MAX} conditions on the alert's own symbol, and refuses more or another symbol's`, () => {
    const five = { ...crossAndLevel, conditions: Array.from({ length: 5 }, (_, i) => ({ condition: "greater-than" as const, price: 100 + i })) };
    expect(alertInputProblemOfList(five)).toBeNull();
    expect(alertInputProblemOfList({ ...five, conditions: [...five.conditions, { condition: "less-than", price: 300 }] })).toMatch(/at most 5 conditions/);
    expect(alertInputProblemOfList({ ...five, conditions: [] })).toMatch(/at least one/);
    expect(alertInputProblemOfList({ ...five, conditions: undefined })).toMatch(/list of conditions/);
    expect(alertInputProblemOfList({ ...crossAndLevel, conditions: [crossAndLevel.conditions[0], { ...crossAndLevel.conditions[1], symbol: "AAPL" }] })).toBeNull();
    expect(alertInputProblemOfList({ ...crossAndLevel, conditions: [crossAndLevel.conditions[0], { ...crossAndLevel.conditions[1], symbol: "MSFT" }] })).toBe(
      "Condition 2: A Price Alert's conditions are all on its symbol, AAPL."
    );
    expect(alertInputProblemOfList({ ...crossAndLevel, conditions: [crossAndLevel.conditions[0], { condition: "less-than", price: -1 }] })).toMatch(/^Condition 2: .*price/);
    // A condition's own symbol is never kept: every one is on the alert's.
    const kept = alertInputOfList({ ...crossAndLevel, conditions: [{ ...crossAndLevel.conditions[0], symbol: "AAPL" } as never, crossAndLevel.conditions[1]] });
    expect(kept.conditions[0]).toEqual({ condition: "crossing-up", price: 210 });
  });
});
