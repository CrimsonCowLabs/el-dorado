import { EQUITY_SESSION_MINUTES, TPO_BRACKET_MINUTES, coreBrackets, etClock } from "@crimsoncowlabs/el-dorado-market-calendar";
import type { Candle } from "./api";
import { hasIntradayBars } from "./chartTime";
import { newYorkDay, utcDay } from "./chartOverlays";
import { VALUE_AREA_SHARE } from "./volumeProfile";

/**
 * The TPO, or market profile (#213): for each trading day, the prices each half hour of regular
 * hours traded at, lettered by the half hour, with the point of control and the 70% value area.
 *
 * Regular hours and their brackets come from the market calendar alone (ADR-0012, coreBrackets()):
 * TPO_BRACKET_MINUTES from the core open, lettered A, B, C, ... in turn (M the last of a full day's
 * thirteen), the last ending at the close, so an early close's day has fewer (A to G) and a holiday
 * has no profile. A bar is counted in the bracket its start falls in; one outside regular hours is
 * left out. The chart builds it from the stored 30-minute bars of regular hours (each a bracket),
 * whatever its own Bar Interval; finer bars work too, a bracket's bars taken together.
 *
 * Prices are cut into rows of one height for every profile drawn (tpoRowHeight()), each row from a
 * whole multiple of it, so the days line up: a bracket puts its letter in every row from the one its
 * low is in to the one its high is in (a low on a row's edge is in the row above it, a high on one in
 * the row below, since the bracket didn't trade inside the row above). A day's rows run from its
 * lowest to its highest, a row no bracket reached left empty.
 *
 * The **point of control** is the row with the most letters; should rows tie, the one whose middle
 * is nearest the middle of the day's range, the lower if that ties too. The **value area** is the
 * rows around it holding 70% of the day's letters, by the standard pair method: from the point of
 * control, the next two rows above and the next two below are weighed (one, or none, at the day's
 * edge), and the pair with more letters is taken in, both pairs when level, until it holds 70% or
 * more.
 */

/** The most rows the widest day's range is cut into. */
export const TPO_MAX_ROWS = 30;
/** How many trading days get a profile: the latest that have regular-hours bars. */
export const TPO_DAYS = 10;
/** The Chart Window whose 30-minute bars the TPO is built from. */
export const TPO_WINDOW = "5D";
/** How many trading days TPO_WINDOW holds. */
const WINDOW_DAYS = 5;
/** The brackets of a full day of regular hours (13). */
const FULL_DAY_BRACKETS = Math.ceil((EQUITY_SESSION_MINUTES.coreClose - EQUITY_SESSION_MINUTES.coreOpen) / TPO_BRACKET_MINUTES);
/**
 * The chart fetches the TPO's bars as TPO_WINDOW's 30-minute bars of regular hours with this
 * many before them: a day more than TPO_DAYS needs, as full days hold the most bars, so the
 * earliest day fetched, which may be cut short, is never one shown.
 */
export const TPO_WARMUP_BARS = FULL_DAY_BRACKETS * (TPO_DAYS - WINDOW_DAYS + 1);

export type TpoRow = {
  low: number;
  high: number;
  /** The letters of the brackets that traded in the row, in bracket order: "ABE". */
  letters: string;
};

export type TpoProfile = {
  /** The trading day, YYYY-MM-DD in New York. */
  date: string;
  /** When its first bracket (A) starts, UTC epoch seconds. */
  start: number;
  /** When its regular hours end, UTC epoch seconds. */
  end: number;
  /** How many brackets its regular hours hold, traded or not: 13, or 7 on an early close. */
  brackets: number;
  /** Lowest first, each `rowHeight` high, the first's low a whole multiple of it. */
  rows: TpoRow[];
  rowHeight: number;
  /** Every letter in the day's rows. */
  total: number;
  /** The point of control: the index of the row with the most letters. */
  poc: number;
  /** The value area, as the indexes of its lowest and highest rows. */
  valueArea: { from: number; to: number };
};

/** A bracket's letter: A for the first, B the next, ... */
export function bracketLetter(index: number): string {
  return String.fromCharCode(65 + index);
}

const NICE = [1, 2, 2.5, 5];

/**
 * The row height for profiles whose widest day spans `range`: the smallest of 1, 2, 2.5 or 5 times
 * a power of ten that cuts it into TPO_MAX_ROWS rows or fewer (a range of 30 has rows of 1, of 12
 * rows of 0.5). A range of nothing has rows of a cent.
 */
export function tpoRowHeight(range: number): number {
  if (!(range > 0) || !Number.isFinite(range)) return 0.01;
  const least = range / TPO_MAX_ROWS;
  let power = 10 ** Math.floor(Math.log10(least));
  for (;;) {
    for (const n of NICE) {
      const step = n * power;
      if (step >= least * (1 - 1e-9)) return clean(step);
    }
    power *= 10;
  }
}

/** A price as a multiple of a row height, rid of floating-point dust. */
function clean(price: number): number {
  return Number(price.toPrecision(12));
}

type Bracket = { index: number; low: number; high: number };
type Day = { date: string; start: number; end: number; brackets: number; traded: Map<number, Bracket> };

/** The regular-hours brackets each day's bars traded, by day in time order. */
function bracketDays(bars: readonly Candle[], until: number | undefined): Day[] {
  const days = new Map<string, Day>();
  for (const bar of bars) {
    if (!Number.isFinite(bar.low) || !Number.isFinite(bar.high)) continue;
    const clock = etClock(new Date(bar.time * 1000));
    const brackets = coreBrackets(clock.date);
    if (!brackets) continue;
    const index = brackets.findIndex((b) => clock.minutes >= b.open && clock.minutes < b.close);
    if (index === -1) continue;
    // Epoch seconds of the minute the bar starts at, so the day's times follow from it.
    const minuteStart = Math.floor(bar.time / 60) * 60;
    const bracket = brackets[index];
    // In replay, only the brackets that had ended by its moment.
    if (until !== undefined && minuteStart + (bracket.close - clock.minutes) * 60 > until) continue;
    let day = days.get(clock.date);
    if (!day) {
      const open = minuteStart - (clock.minutes - brackets[0].open) * 60;
      day = { date: clock.date, start: open, end: open + (brackets[brackets.length - 1].close - brackets[0].open) * 60, brackets: brackets.length, traded: new Map() };
      days.set(clock.date, day);
    }
    const low = Math.min(bar.low, bar.high);
    const high = Math.max(bar.low, bar.high);
    const seen = day.traded.get(index);
    if (seen) {
      seen.low = Math.min(seen.low, low);
      seen.high = Math.max(seen.high, high);
    } else day.traded.set(index, { index, low, high });
  }
  return [...days.values()].sort((a, b) => a.start - b.start);
}

/** The row a price is in, rows `step` high from 0 (a price on an edge is in the row above). */
function rowOf(price: number, step: number): number {
  return Math.floor(price / step + 1e-9);
}

/** The highest row a bracket from `low` to `high` reached: a high on a row's edge stops below it,
 * since the bracket didn't trade inside that row (unless its low is there too). */
function topRowOf(low: number, high: number, step: number): number {
  return Math.max(rowOf(low, step), Math.ceil(high / step - 1e-9) - 1);
}

function dayProfile(day: Day, step: number): TpoProfile {
  const brackets = [...day.traded.values()].sort((a, b) => a.index - b.index);
  const lowest = Math.min(...brackets.map((b) => b.low));
  const highest = Math.max(...brackets.map((b) => b.high));
  const first = rowOf(lowest, step);
  const count = Math.max(...brackets.map((b) => topRowOf(b.low, b.high, step))) - first + 1;
  const rows: TpoRow[] = Array.from({ length: count }, (_, i) => ({ low: clean((first + i) * step), high: clean((first + i + 1) * step), letters: "" }));
  for (const b of brackets) {
    for (let k = rowOf(b.low, step); k <= topRowOf(b.low, b.high, step); k++) rows[k - first].letters += bracketLetter(b.index);
  }
  const total = rows.reduce((sum, r) => sum + r.letters.length, 0);

  const middle = (lowest + highest) / 2;
  const fromMiddle = (i: number) => Math.abs((rows[i].low + rows[i].high) / 2 - middle);
  let poc = 0;
  for (let i = 1; i < count; i++) {
    const more = rows[i].letters.length - rows[poc].letters.length;
    if (more > 0 || (more === 0 && fromMiddle(i) < fromMiddle(poc) - 1e-9)) poc = i;
  }

  let from = poc;
  let to = poc;
  let held = rows[poc].letters.length;
  const target = total * VALUE_AREA_SHARE;
  const letters = (i: number) => (i >= 0 && i < count ? rows[i].letters.length : 0);
  while (held < target && (from > 0 || to < count - 1)) {
    const below = from > 0 ? letters(from - 1) + letters(from - 2) : -1;
    const above = to < count - 1 ? letters(to + 1) + letters(to + 2) : -1;
    const takeBelow = below >= above;
    const takeAbove = above >= below;
    if (takeBelow) {
      held += below;
      from = Math.max(0, from - 2);
    }
    if (takeAbove) {
      held += above;
      to = Math.min(count - 1, to + 2);
    }
  }
  return { date: day.date, start: day.start, end: day.end, brackets: day.brackets, rows, rowHeight: step, total, poc, valueArea: { from, to } };
}

/**
 * The profiles of the latest `days` trading days `bars` have regular-hours bars on, oldest first.
 * `until` (UTC epoch seconds, a replay's moment) leaves out every bracket that hadn't ended by
 * then; `rowHeight` is tpoRowHeight() of the widest day's range unless given.
 */
export function tpoProfiles(bars: readonly Candle[], options: { days?: number; until?: number; rowHeight?: number } = {}): TpoProfile[] {
  const days = bracketDays(bars, options.until).slice(-(options.days ?? TPO_DAYS));
  if (days.length === 0) return [];
  const ranges = days.map((d) => {
    const brackets = [...d.traded.values()];
    return Math.max(...brackets.map((b) => b.high)) - Math.min(...brackets.map((b) => b.low));
  });
  const step = options.rowHeight ?? tpoRowHeight(Math.max(...ranges));
  return days.map((d) => dayProfile(d, step));
}

/** Where a profile is drawn among the chart's bars: from logical `from` (its first bracket's left
 * edge), each bracket's column `column` bars wide. */
export type TpoPlacement = { profile: TpoProfile; from: number; column: number };

/**
 * Where each profile goes among the drawn bars (`times`, ascending), as logical positions. At an
 * intraday interval, from where the day's regular hours open, measured back from its first bar in
 * them (a bar stamped after the open, as a source's on the clock hour, or a first bracket with no
 * bar, sits that far in), each bracket as many bars wide as its half hour holds (6 at 5m, half a bar
 * at 1h); at 1D within the day's own
 * bar, the day's brackets sharing it. A day without a bar drawn isn't placed, and at intervals
 * longer than a day, whose bars hold several days, none is.
 */
export function tpoPlacements(profiles: readonly TpoProfile[], times: readonly number[]): TpoPlacement[] {
  if (profiles.length === 0 || times.length === 0) return [];
  const gaps = times
    .slice(1)
    .map((t, i) => t - times[i])
    .sort((a, b) => a - b);
  const gap = gaps[gaps.length >> 1] ?? 0;
  const intraday = hasIntradayBars(times.map((time) => ({ time })));
  if (intraday) {
    if (!(gap > 0)) return [];
    const column = (TPO_BRACKET_MINUTES * 60) / gap;
    return profiles.flatMap((profile) => {
      const first = times.findIndex((t) => t >= profile.start && t < profile.end && newYorkDay(t) === profile.date);
      return first === -1 ? [] : [{ profile, from: first - 0.5 - (times[first] - profile.start) / gap, column }];
    });
  }
  // Daily bars: a gap of more than a day and a half is weeks or months (or nD bars).
  if (times.length > 1 && gap > 1.5 * 86_400) return [];
  return profiles.flatMap((profile) => {
    const at = times.findIndex((t) => utcDay(t) === profile.date);
    return at === -1 ? [] : [{ profile, from: at - 0.5, column: 1 / profile.brackets }];
  });
}
