import { describe, expect, it } from "vitest";
import {
  alertInputProblem,
  alertMessage,
  barKey,
  checkAlert,
  isDelayed,
  NO_ALERT_STATE,
  quoteTimeMs,
  REAL_TIME_WITHIN_MS,
  sourceLabel,
  type AlertState,
  type PriceAlertInput,
} from "./alerts.js";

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
const quote = (price: number, time: number | null = null, source = "nasdaq") => ({ price, source, time });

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
    const check = checkAlert(alert, quote(201, CORE - 1000, "plugin:tastytrade"), { lastPrice: 199, lastFiredBar: null }, CORE, false);
    expect(check).toEqual({
      kind: "fire",
      state: { lastPrice: 201, lastFiredBar: null },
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
    expect(state.lastPrice).toBe(201);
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
    expect(alertInputProblem({ ...alert, interval: "2h" })).toMatch(/Bar Interval/);
    expect(alertInputProblem({ ...alert, note: "x".repeat(201) })).toMatch(/note/);
  });
});
