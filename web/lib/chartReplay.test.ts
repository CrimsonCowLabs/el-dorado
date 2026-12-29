import { afterEach, describe, expect, it, vi } from "vitest";
import { playReplay, REPLAY_OFF, replayedCount, replayedEvents, replayRange, replayReducer, type Replay } from "./chartReplay";

const H = 3_600;
// Five hourly bars, 10:00 to 14:00 (seconds from a midnight).
const hourly = [10, 11, 12, 13, 14].map((h) => h * H);

describe("starting a replay", () => {
  it("picks a start bar, hiding every later bar", () => {
    const picking = replayReducer(REPLAY_OFF, { type: "pick" }, hourly);
    expect(picking).toEqual({ mode: "picking" });
    expect(replayedCount(hourly, picking)).toBe(5);
    const on = replayReducer(picking, { type: "start", time: 12 * H }, hourly);
    expect(on).toMatchObject({ mode: "replaying", playing: false, speed: 1 });
    expect(replayedCount(hourly, on)).toBe(3);
  });
});

describe("stepping", () => {
  const on = () => replayReducer({ mode: "picking" }, { type: "start", time: 11 * H }, hourly);

  it("shows the next bar each step, until the last, where it stays", () => {
    let r = on();
    expect(replayedCount(hourly, r)).toBe(2);
    for (const n of [3, 4, 5, 5]) {
      r = replayReducer(r, { type: "step" }, hourly);
      expect(replayedCount(hourly, r)).toBe(n);
    }
  });
});

describe("playing", () => {
  afterEach(() => vi.useRealTimers());
  const on = () => replayReducer({ mode: "picking" }, { type: "start", time: 10 * H }, hourly);

  it("plays and pauses at the chosen speed, and stops by itself at the last bar", () => {
    let r: Replay = replayReducer(on(), { type: "speed", speed: 3 }, hourly);
    r = replayReducer(r, { type: "play" }, hourly);
    expect(r).toMatchObject({ playing: true, speed: 3 });
    expect(replayReducer(r, { type: "pause" }, hourly)).toMatchObject({ playing: false, speed: 3 });
    for (let i = 0; i < 4; i++) r = replayReducer(r, { type: "step" }, hourly);
    expect(replayedCount(hourly, r)).toBe(5);
    expect(r).toMatchObject({ playing: false });
    // At the last bar there is nothing to play.
    expect(replayReducer(r, { type: "play" }, hourly)).toMatchObject({ playing: false });
  });

  for (const [speed, ms] of [[1, 1000], [3, 333], [10, 100]] as const) {
    it(`steps one bar every ${ms} ms at ${speed}×`, () => {
      vi.useFakeTimers();
      const step = vi.fn();
      const stop = playReplay(speed, step);
      vi.advanceTimersByTime(ms - 1);
      expect(step).toHaveBeenCalledTimes(0);
      vi.advanceTimersByTime(1);
      expect(step).toHaveBeenCalledTimes(1);
      vi.advanceTimersByTime(ms * 4);
      expect(step).toHaveBeenCalledTimes(5);
      stop();
      vi.advanceTimersByTime(10 * ms);
      expect(step).toHaveBeenCalledTimes(5);
    });
  }
});

describe("the moment a replay is at", () => {
  const DAY = 86_400;
  // 5m bars of one session day (from 09:30) and daily bars at UTC midnight, Monday to Friday.
  const MON = 1_700_438_400; // a Monday's UTC midnight
  const fives = Array.from({ length: 78 }, (_, k) => MON + DAY + 14.5 * H + k * 300); // Tuesday
  const daily = [0, 1, 2, 3, 4].map((k) => MON + k * DAY);

  it("keeps to bars that had ended by it at another Bar Interval, so nothing after it leaks", () => {
    // Replaying Tuesday's 5m bars at 10:05 (its eighth bar)...
    const at = replayReducer({ mode: "picking" }, { type: "start", time: fives[7] }, fives);
    // ...shows only Monday's daily bar: Tuesday's hadn't ended.
    expect(replayedCount(daily, at)).toBe(1);
    // Replaying the daily bars at Tuesday shows every one of Tuesday's 5m bars.
    const tuesday = replayReducer({ mode: "picking" }, { type: "start", time: daily[1] }, daily);
    expect(replayedCount(fives, tuesday)).toBe(78);
    expect(replayedCount(daily, tuesday)).toBe(2);
  });

  it("ends a Friday's daily bar at the end of its day, not at Monday's bar", () => {
    const week = [0, 1, 2, 3, 4, 7].map((k) => MON + k * DAY);
    const friday = replayReducer({ mode: "picking" }, { type: "start", time: week[4] }, week);
    expect(friday).toMatchObject({ until: MON + 5 * DAY });
  });

  it("hides every Chart Overlay event after it, a dated one until its whole day has passed", () => {
    const at = replayReducer({ mode: "picking" }, { type: "start", time: daily[1] }, daily); // to Wednesday 00:00 UTC
    const events = [
      { date: "2023-11-20", title: "Mon" },
      { date: "2023-11-21", title: "Tue" },
      { date: "2023-11-22", title: "Wed" },
      { time: MON + 2 * DAY - 1, title: "Tue 23:59:59" },
      { time: MON + 2 * DAY, title: "Wed 00:00" },
    ].map((e) => ({ ...e, details: [] }));
    expect(replayedEvents(events, at).map((e) => e.title)).toEqual(["Mon", "Tue", "Tue 23:59:59"]);
    expect(replayedEvents(events, REPLAY_OFF)).toBe(events);
  });
});

describe("exiting", () => {
  it("returns to the live chart, from picking or replaying", () => {
    const on = replayReducer({ mode: "picking" }, { type: "start", time: 11 * H }, hourly);
    expect(replayReducer({ ...on, playing: true } as Replay, { type: "exit" }, hourly)).toEqual(REPLAY_OFF);
    expect(replayReducer({ mode: "picking" }, { type: "exit" }, hourly)).toEqual(REPLAY_OFF);
    expect(replayedCount(hourly, REPLAY_OFF)).toBe(5);
  });
});

describe("the view in replay", () => {
  it("stays put as later bars are hidden, so the start bar is where it was picked", () => {
    expect(replayRange({ from: 20, to: 49.5 }, 50, 31)).toEqual({ from: 20, to: 49.5 });
  });

  it("stays put while new bars still fit, then follows them at the right edge", () => {
    expect(replayRange({ from: 20, to: 49.5 }, 31, 32)).toEqual({ from: 20, to: 49.5 });
    expect(replayRange({ from: 20, to: 49.5 }, 50, 51)).toEqual({ from: 21, to: 50.5 });
  });

  it("isn't moved when the same bars come again (a refetch)", () => {
    expect(replayRange({ from: 20, to: 30.2 }, 31, 31)).toEqual({ from: 20, to: 30.2 });
  });

  it("isn't moved by new bars when the User has scrolled back from the last one", () => {
    expect(replayRange({ from: 0, to: 20 }, 31, 32)).toEqual({ from: 0, to: 20 });
  });
});
