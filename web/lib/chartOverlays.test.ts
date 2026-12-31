import { describe, expect, it } from "vitest";
import { layoutMarkers, MARKER_BOTTOM, MARKER_RADIUS, markerAt, newYorkDay, newYorkOpen, placeOverlayEvents } from "./chartOverlays";
import type { ChartOverlayEvent, ChartOverlayInfo } from "./chartOverlaysApi";

// #164: a Chart Overlay's events land on the bar that holds them at every Bar Interval.

const EARNINGS: ChartOverlayInfo = { key: "earnings", name: "Earnings", label: "E", color: "#ffb020", kind: "events" };
const INSIDER: ChartOverlayInfo = { key: "insider", name: "Insider trades", label: "I", color: "#4fc3f7", kind: "events" };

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

// #172: the open is 09:30 New York time whatever the season, so 14:30 UTC under EST (November to
// March) and 13:30 UTC under EDT. A day's marker goes on its first regular-hours bar either way.

/** New York's UTC offsets as ISO suffixes. */
const EST = "-05:00";
const EDT = "-04:00";

/**
 * Bars every `step` seconds on each day, from New York's 09:30 open to the 16:00 close in New York
 * time (`offset`); with `ext`, from 04:00 to 20:00, each Market Session's bars from its own open as
 * the server builds them, so a session's last bar can be short.
 */
function sessionBars(days: readonly string[], offset: string, step: number, ext = false): number[] {
  const sessions: Array<[string, string]> = ext
    ? [["04:00", "09:30"], ["09:30", "16:00"], ["16:00", "20:00"]]
    : [["09:30", "16:00"]];
  return days.flatMap((day) =>
    sessions.flatMap(([from, to]) => {
      const out: number[] = [];
      for (let t = at(`${day}T${from}:00${offset}`); t < at(`${day}T${to}:00${offset}`); t += step) out.push(t);
      return out;
    })
  );
}

const SEASON_INTERVALS: Array<[string, number]> = [
  ["1m", MINUTE],
  ["5m", 5 * MINUTE],
  ["15m", 15 * MINUTE],
  ["30m", 30 * MINUTE],
  ["1h", 60 * MINUTE],
  ["4h", 240 * MINUTE],
];

describe("placeOverlayEvents on intraday bars through the year", () => {
  const JANUARY = ["2026-01-12", "2026-01-13", "2026-01-14", "2026-01-15", "2026-01-16"]; // EST
  const JULY = ["2026-07-06", "2026-07-07", "2026-07-08", "2026-07-09", "2026-07-10"]; // EDT

  describe.each([
    ["off", false],
    ["on", true],
  ])("with EXT %s", (_label, ext) => {
    it.each(SEASON_INTERVALS)("marks a January day at its first regular-hours bar at %s", (_interval, step) => {
      const times = sessionBars(JANUARY, EST, step, ext);
      const now = at("2026-01-17T12:00:00Z");
      expect(placed(times, [{ date: "2026-01-14", title: "Earnings", details: [] }], now)).toEqual([at("2026-01-14T14:30:00Z")]);
    });

    it.each(SEASON_INTERVALS)("marks a July day at its first regular-hours bar at %s", (_interval, step) => {
      const times = sessionBars(JULY, EDT, step, ext);
      const now = at("2026-07-11T12:00:00Z");
      expect(placed(times, [{ date: "2026-07-08", title: "Earnings", details: [] }], now)).toEqual([at("2026-07-08T13:30:00Z")]);
    });
  });

  // Daylight saving starts on Sunday 8 March 2026 and ends on Sunday 1 November 2026.
  const AROUND_DST = [
    {
      name: "starts",
      before: ["2026-03-02", "2026-03-03", "2026-03-04", "2026-03-05", "2026-03-06"],
      beforeOffset: EST,
      after: ["2026-03-09", "2026-03-10", "2026-03-11", "2026-03-12", "2026-03-13"],
      afterOffset: EDT,
      sunday: "2026-03-08",
    },
    {
      name: "ends",
      before: ["2026-10-26", "2026-10-27", "2026-10-28", "2026-10-29", "2026-10-30"],
      beforeOffset: EDT,
      after: ["2026-11-02", "2026-11-03", "2026-11-04", "2026-11-05", "2026-11-06"],
      afterOffset: EST,
      sunday: "2026-11-01",
    },
  ];

  describe.each(AROUND_DST)("the weekend daylight saving $name", ({ before, beforeOffset, after, afterOffset, sunday }) => {
    const friday = before[before.length - 1];
    const monday = after[0];
    const lastFriday = after[after.length - 1];
    it.each(SEASON_INTERVALS)("marks the Friday before and the Monday after at their opens at %s", (_interval, step) => {
      const times = [...sessionBars(before, beforeOffset, step, true), ...sessionBars(after, afterOffset, step, true)];
      const now = at(`${lastFriday}T23:00:00Z`);
      expect(placed(times, [{ date: friday, title: "A trade", details: [] }], now)).toEqual([at(`${friday}T09:30:00${beforeOffset}`)]);
      expect(placed(times, [{ date: monday, title: "A trade", details: [] }], now)).toEqual([at(`${monday}T09:30:00${afterOffset}`)]);
    });

    it("marks the Sunday it changes on at the Friday's last bar", () => {
      const times = [...sessionBars(before, beforeOffset, 5 * MINUTE), ...sessionBars(after, afterOffset, 5 * MINUTE)];
      const now = at(`${lastFriday}T23:00:00Z`);
      expect(placed(times, [{ date: sunday, title: "A trade", details: [] }], now)).toEqual([at(`${friday}T15:55:00${beforeOffset}`)]);
    });

    it("marks the Monday after, still to come, at its open past the last bar", () => {
      const times = sessionBars(before, beforeOffset, 5 * MINUTE, true);
      const now = at(`${friday}T23:00:00Z`);
      const open = at(`${monday}T09:30:00${afterOffset}`);
      const byDay = placeOverlayEvents([{ info: EARNINGS, events: [{ date: monday, title: "Next earnings", details: [] }] }], times, now);
      const byMoment = placeOverlayEvents([{ info: EARNINGS, events: [{ time: open, title: "Next earnings", details: [] }] }], times, now);
      expect(byDay.map((g) => [g.ahead, g.logical])).toEqual(byMoment.map((g) => [g.ahead, g.logical]));
      expect(byDay[0].ahead).toBe(true);
    });
  });

  it("marks today, before the open, at the open past the premarket's last bar", () => {
    // Friday 16 January 2026 at 08:00 EST: the premarket's bars are loaded, the open's aren't yet.
    const now = at("2026-01-16T08:00:00-05:00");
    const times = sessionBars(JANUARY, EST, 5 * MINUTE, true).filter((t) => t <= now);
    const open = at("2026-01-16T09:30:00-05:00");
    const byDay = placeOverlayEvents([{ info: EARNINGS, events: [{ date: "2026-01-16", title: "Earnings", details: [] }] }], times, now);
    const byMoment = placeOverlayEvents([{ info: EARNINGS, events: [{ time: open, title: "Earnings", details: [] }] }], times, now);
    expect(byDay[0].ahead).toBe(true);
    expect(byDay.map((g) => g.logical)).toEqual(byMoment.map((g) => g.logical));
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

describe("newYorkOpen", () => {
  it("is 09:30 in New York: 14:30 UTC under EST, 13:30 UTC under EDT", () => {
    expect(newYorkOpen("2026-01-14")).toBe(at("2026-01-14T14:30:00Z"));
    expect(newYorkOpen("2026-07-08")).toBe(at("2026-07-08T13:30:00Z"));
  });

  it("follows the change on the days daylight saving starts and ends", () => {
    expect(newYorkOpen("2026-03-07")).toBe(at("2026-03-07T14:30:00Z"));
    expect(newYorkOpen("2026-03-08")).toBe(at("2026-03-08T13:30:00Z")); // starts at 02:00
    expect(newYorkOpen("2026-10-31")).toBe(at("2026-10-31T13:30:00Z"));
    expect(newYorkOpen("2026-11-01")).toBe(at("2026-11-01T14:30:00Z")); // ends at 02:00
  });
});
