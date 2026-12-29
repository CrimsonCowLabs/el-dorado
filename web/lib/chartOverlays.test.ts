import { describe, expect, it } from "vitest";
import { layoutMarkers, MARKER_BOTTOM, MARKER_RADIUS, markerAt, newYorkDay, placeOverlayEvents } from "./chartOverlays";
import type { ChartOverlayEvent, ChartOverlayInfo } from "./chartOverlaysApi";

// #164: a Chart Overlay's events land on the bar that holds them at every Bar Interval.

const EARNINGS: ChartOverlayInfo = { key: "earnings", name: "Earnings", label: "E", color: "#ffb020" };
const INSIDER: ChartOverlayInfo = { key: "insider", name: "Insider trades", label: "I", color: "#4fc3f7" };

const at = (iso: string) => Date.parse(iso) / 1000;
const MINUTE = 60;
const WEEK_DAYS = ["2026-06-01", "2026-06-02", "2026-06-03", "2026-06-04", "2026-06-05"]; // Monday to Friday

/** Regular-session bars every `step` seconds, Monday 1 June to Friday 5 June 2026 (EDT: 13:30 to 20:00 UTC). */
function intraday(step: number): number[] {
  return WEEK_DAYS.flatMap((day) => {
    const open = at(`${day}T13:30:00Z`);
    const close = at(`${day}T20:00:00Z`);
    const out: number[] = [];
    for (let t = open; t < close; t += step) out.push(t);
    return out;
  });
}
const daily = () => [...["2026-05-26", "2026-05-27", "2026-05-28", "2026-05-29"], ...WEEK_DAYS].map((d) => at(`${d}T00:00:00Z`));
const weekly = () => ["2026-05-11", "2026-05-18", "2026-05-26", "2026-06-01"].map((d) => at(`${d}T00:00:00Z`));
const monthly = () => ["2026-03-02", "2026-04-01", "2026-05-01", "2026-06-01"].map((d) => at(`${d}T00:00:00Z`));

const INTERVALS: Array<[string, () => number[]]> = [
  ["1m", () => intraday(MINUTE)],
  ["5m", () => intraday(5 * MINUTE)],
  ["15m", () => intraday(15 * MINUTE)],
  ["30m", () => intraday(30 * MINUTE)],
  ["1h", () => intraday(60 * MINUTE)],
  ["4h", () => intraday(240 * MINUTE)],
  ["1D", daily],
  ["1W", weekly],
  ["1M", monthly],
];

const NOW = at("2026-06-05T21:00:00Z"); // Friday evening, after the close

/** The time of the bar each event of one overlay was put on, or "ahead". */
function placed(times: number[], events: ChartOverlayEvent[], now = NOW) {
  return placeOverlayEvents([{ info: EARNINGS, events }], times, now).map((g) => (g.ahead ? "ahead" : times[g.logical]));
}

describe("placeOverlayEvents at every Bar Interval", () => {
  // The bar each interval holds Wednesday 3 June in: its first intraday bar, its day, week or month.
  const WEDNESDAY: Record<string, string> = {
    "1m": "2026-06-03T13:30:00Z",
    "5m": "2026-06-03T13:30:00Z",
    "15m": "2026-06-03T13:30:00Z",
    "30m": "2026-06-03T13:30:00Z",
    "1h": "2026-06-03T13:30:00Z",
    "4h": "2026-06-03T13:30:00Z",
    "1D": "2026-06-03T00:00:00Z",
    "1W": "2026-06-01T00:00:00Z",
    "1M": "2026-06-01T00:00:00Z",
  };

  it.each(INTERVALS)("marks a day at the bar holding it at %s", (interval, bars) => {
    expect(placed(bars(), [{ date: "2026-06-03", title: "Earnings", details: [] }])).toEqual([at(WEDNESDAY[interval])]);
  });

  // A Saturday has no bar: the last bar before it holds it.
  const SATURDAY: Record<string, string> = {
    "1m": "2026-06-05T19:59:00Z",
    "5m": "2026-06-05T19:55:00Z",
    "15m": "2026-06-05T19:45:00Z",
    "30m": "2026-06-05T19:30:00Z",
    "1h": "2026-06-05T19:30:00Z",
    "4h": "2026-06-05T17:30:00Z",
    "1D": "2026-06-05T00:00:00Z",
    "1W": "2026-06-01T00:00:00Z",
    "1M": "2026-06-01T00:00:00Z",
  };
  it.each(INTERVALS)("marks a past day with no bar of its own at the bar before it at %s", (interval, bars) => {
    const saturdayNoon = at("2026-06-06T16:00:00Z");
    expect(placed(bars(), [{ date: "2026-06-06", title: "A trade", details: [] }], saturdayNoon)).toEqual([at(SATURDAY[interval])]);
  });

  it.each(INTERVALS)("marks a day still to come past the last bar at %s, never before it", (interval, bars) => {
    const times = bars();
    const [group] = placeOverlayEvents([{ info: EARNINGS, events: [{ date: "2026-07-30", title: "Next earnings", details: [] }] }], times, NOW);
    expect(group.ahead).toBe(true);
    expect(group.logical).toBeGreaterThan(times.length - 1);
  });

  it.each(INTERVALS)("doesn't mark a day before the first loaded bar at %s", (_interval, bars) => {
    expect(placed(bars(), [{ date: "2026-01-02", title: "Old", details: [] }])).toEqual([]);
  });

  it("marks a moment at the intraday bar it falls in, and at its New York day's bar at 1D", () => {
    const event = { time: at("2026-06-03T15:07:00Z"), title: "At a moment", details: [] };
    expect(placed(intraday(5 * MINUTE), [event])).toEqual([at("2026-06-03T15:05:00Z")]);
    expect(placed(intraday(60 * MINUTE), [event])).toEqual([at("2026-06-03T14:30:00Z")]);
    // 01:00 UTC on Thursday is still Wednesday in New York.
    expect(placed(daily(), [{ ...event, time: at("2026-06-04T01:00:00Z") }])).toEqual([at("2026-06-03T00:00:00Z")]);
  });

  it("marks a holiday Monday at its week's bar at 1W, though the week's bar starts on the Tuesday", () => {
    // 25 May 2026 is Memorial Day: that week's bar is stamped Tuesday 26 May.
    expect(placed(weekly(), [{ date: "2026-05-25", title: "A trade", details: [] }])).toEqual([at("2026-05-26T00:00:00Z")]);
    // A month's bar stamped on its first trading day still holds the 1st.
    expect(placed(monthly(), [{ date: "2026-03-01", title: "A trade", details: [] }])).toEqual([at("2026-03-02T00:00:00Z")]);
  });

  it("marks a past day after the last loaded bar on the last bar", () => {
    // Saturday's bar-less day, seen on Monday, before Monday's bars are loaded.
    expect(placed(daily(), [{ date: "2026-06-06", title: "A trade", details: [] }], at("2026-06-08T12:00:00Z"))).toEqual([at("2026-06-05T00:00:00Z")]);
  });

  it("marks nothing, and fails on nothing, with no events or no bars", () => {
    expect(placeOverlayEvents([{ info: EARNINGS, events: [] }], daily(), NOW)).toEqual([]);
    expect(placeOverlayEvents([], daily(), NOW)).toEqual([]);
    expect(placeOverlayEvents([{ info: EARNINGS, events: [{ date: "2026-06-03", title: "E", details: [] }] }], [], NOW)).toEqual([]);
  });
});

describe("placeOverlayEvents' markers", () => {
  it("shares one marker among an overlay's events at one bar, each overlay on its own row", () => {
    const groups = placeOverlayEvents(
      [
        { info: EARNINGS, events: [{ date: "2026-06-03", title: "Earnings", details: [] }] },
        {
          info: INSIDER,
          events: [
            { date: "2026-06-03", title: "A sale", details: [], color: "#ff3d3d" },
            { date: "2026-06-03", title: "Another sale", details: [], color: "#ff3d3d" },
            { date: "2026-06-04", title: "A sale", details: [], color: "#ff3d3d" },
            { date: "2026-06-04", title: "A buy", details: [], color: "#00c853" },
          ],
        },
      ],
      daily(),
      NOW
    );
    expect(groups.map((g) => [g.overlay.key, g.lane, g.logical, g.events.length, g.label, g.color])).toEqual([
      ["earnings", 0, 6, 1, "E", "#ffb020"],
      ["insider", 1, 6, 2, "I", "#ff3d3d"],
      // A buy and a sale together take the overlay's own colour.
      ["insider", 1, 7, 2, "I", "#4fc3f7"],
    ]);
  });
});

describe("layoutMarkers and markerAt", () => {
  const groups = placeOverlayEvents(
    [
      { info: EARNINGS, events: [{ date: "2026-06-03", title: "Earnings", details: [] }] },
      { info: INSIDER, events: [{ date: "2026-06-03", title: "A sale", details: [] }] },
    ],
    daily(),
    NOW
  );
  const pane = { width: 400, height: 200 };
  const spots = layoutMarkers(groups, (l) => 10 + l * 20, pane);

  it("puts each marker at its bar's x, its row up from the bottom of the pane", () => {
    const bottom = pane.height - MARKER_BOTTOM - MARKER_RADIUS;
    expect(spots.map((s) => [s.group.overlay.key, s.x, s.y])).toEqual([
      ["earnings", 130, bottom],
      ["insider", 130, bottom - 2 * MARKER_RADIUS - 3],
    ]);
  });

  it("leaves out a marker off the pane", () => {
    expect(layoutMarkers(groups, () => -50, pane)).toEqual([]);
    expect(layoutMarkers(groups, () => null, pane)).toEqual([]);
  });

  it("finds the marker under a pointer, within its tolerance", () => {
    expect(markerAt(spots, { x: 131, y: spots[0].y + 1 }, 2)?.group.overlay.key).toBe("earnings");
    expect(markerAt(spots, { x: 130, y: spots[1].y }, 2)?.group.overlay.key).toBe("insider");
    expect(markerAt(spots, { x: 160, y: spots[0].y }, 2)).toBeNull();
    expect(markerAt(spots, { x: 130 + MARKER_RADIUS + 6, y: spots[0].y }, 8)?.group.overlay.key).toBe("earnings");
  });
});

describe("newYorkDay", () => {
  it("is the day in New York", () => {
    expect(newYorkDay(at("2026-06-04T01:00:00Z"))).toBe("2026-06-03");
    expect(newYorkDay(at("2026-06-04T13:00:00Z"))).toBe("2026-06-04");
  });
});
