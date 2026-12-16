// What a Settings board row shows from one moment to the next (#81, #87), kept free of React:
// the page's signature move. After a save, or when a check's result changes, the row's value
// flips to its new value and its lamp relights; each such change is a new turn. While the row
// saves or checks, its lamp says so and its value holds, so the saved value lands in one flip
// rather than showing early and flipping again when the save is done.

import type { SettingsLamp } from "./settingsBoard";

/** What one board row shows now: its value and lamp, and what is needed to tell when it flips. */
export type SettingsRowFace = {
  /** The value shown. */
  value: string;
  /** The lamp shown. */
  lamp: SettingsLamp;
  /** The last lamp shown while nothing was under way, which a check's result is told from;
   * null until there has been one. */
  settled: SettingsLamp | null;
  /** The row's successful saves the face has shown. */
  saves: number;
  /** Counts the flips: a new turn flips the value and relights the lamp. */
  turn: number;
};

const busy = (lamp: SettingsLamp) => lamp === "saving" || lamp === "checking";

/**
 * The row's face once the row is `row` and has been saved `saves` times, from the face it showed
 * (none on its first render). Nothing flips while the row loads (its value still ""), the first
 * time it shows a value, or while the board is `loading`, its queries answering one after
 * another (a row's value may change as each does). Afterwards a new turn comes when a save succeeds (`saves` went up), even
 * one that leaves the value as it was, when the value changes, or when the lamp settles somewhere
 * else than it last did, as after a check that failed or passed again. Returns `face` itself
 * when nothing it shows changed.
 */
export function settingsRowFace(
  face: SettingsRowFace | undefined,
  row: { value: string; lamp: SettingsLamp },
  saves: number,
  loading = false
): SettingsRowFace {
  let next: SettingsRowFace;
  if (!face || face.value === "" || loading) {
    next = { value: row.value, lamp: row.lamp, settled: busy(row.lamp) ? null : row.lamp, saves, turn: face?.turn ?? 0 };
  } else if (busy(row.lamp)) {
    next = { ...face, lamp: row.lamp };
  } else {
    const flips =
      saves !== face.saves || row.value !== face.value || (face.settled !== null && row.lamp !== face.settled);
    next = { value: row.value, lamp: row.lamp, settled: row.lamp, saves, turn: flips ? face.turn + 1 : face.turn };
  }
  return face && sameFace(face, next) ? face : next;
}

const sameFace = (a: SettingsRowFace, b: SettingsRowFace) =>
  a.value === b.value && a.lamp === b.lamp && a.settled === b.settled && a.saves === b.saves && a.turn === b.turn;
