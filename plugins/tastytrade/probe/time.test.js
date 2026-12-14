import { describe, expect, it } from "vitest";
import { inOvernightWindow, lastSundayEvening } from "./time.js";

describe("lastSundayEvening", () => {
  it.each([
    // Monday 11:00 ET: the evening before.
    ["2026-12-14T16:00:00Z", "2026-12-14T01:00:00Z"],
    // Sunday 15:00 ET, before 20:00: the Sunday a week before.
    ["2026-12-13T20:00:00Z", "2026-12-07T01:00:00Z"],
    // Sunday 20:00 ET exactly: that one.
    ["2026-12-14T01:00:00Z", "2026-12-14T01:00:00Z"],
    // The day after the clocks went back (Sunday 2026-11-01, 20:00 EST).
    ["2026-11-02T12:00:00Z", "2026-11-02T01:00:00Z"],
    // The day after they went forward (Sunday 2027-03-14, 20:00 EDT).
    ["2027-03-15T12:00:00Z", "2027-03-15T00:00:00Z"],
  ])("at %s is %s", (now, expected) => {
    expect(lastSundayEvening(new Date(now)).toISOString()).toBe(new Date(expected).toISOString());
  });
});

describe("inOvernightWindow", () => {
  it.each([
    ["2026-12-15T00:59:00Z", false], // 19:59 ET
    ["2026-12-15T01:00:00Z", true], // 20:00 ET
    ["2026-12-15T08:59:00Z", true], // 03:59 ET
    ["2026-12-15T09:00:00Z", false], // 04:00 ET
  ])("%s is %s", (instant, expected) => {
    expect(inOvernightWindow(new Date(instant))).toBe(expected);
  });
});
