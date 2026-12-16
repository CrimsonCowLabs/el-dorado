import { describe, expect, it } from "vitest";
import { settingsRowFace, type SettingsRowFace } from "./settingsRowFace";
import type { SettingsLamp } from "./settingsBoard";

// #87, the Settings page's signature move: a row's value cell flips to its new value and its lamp
// relights after a save, or when a check's result changes. Each flip is a new turn.

/** The faces a row shows through a run of (value, lamp, saves) states, starting with none. */
function run(...states: Array<[string, SettingsLamp, number?]>): SettingsRowFace[] {
  const faces: SettingsRowFace[] = [];
  let face: SettingsRowFace | undefined;
  for (const [value, lamp, saves = 0] of states) {
    face = settingsRowFace(face, { value, lamp }, saves);
    faces.push(face);
  }
  return faces;
}
const turns = (faces: SettingsRowFace[]) => faces.map((f) => f.turn);

describe("settingsRowFace", () => {
  it("shows the row as it is, still, when it first loads", () => {
    const faces = run(["", "unlit"], ["Anthropic · claude", "lit"]);
    expect(faces.at(-1)).toMatchObject({ value: "Anthropic · claude", lamp: "lit" });
    expect(turns(faces)).toEqual([0, 0]);
  });

  it("holds the value while the row saves, then flips once to the saved value", () => {
    const faces = run(["off", "unlit"], ["off", "saving"], ["on", "saving"], ["on", "lit", 1]);
    expect(faces.map((f) => [f.value, f.lamp])).toEqual([
      ["off", "unlit"],
      ["off", "saving"],
      ["off", "saving"],
      ["on", "lit"],
    ]);
    expect(turns(faces)).toEqual([0, 0, 0, 1]);
  });

  it("flips after a save that leaves the value as it was (a new key, still set)", () => {
    expect(turns(run(["set", "lit"], ["set", "saving"], ["set", "lit", 1]))).toEqual([0, 0, 1]);
  });

  it("doesn't flip after a save that failed", () => {
    expect(turns(run(["set", "lit"], ["set", "saving"], ["set", "lit", 0]))).toEqual([0, 0, 0]);
  });

  it("flips when a check's result changes the lamp, though the value stays", () => {
    const faces = run(["Anthropic", "lit"], ["Anthropic", "checking"], ["Anthropic", "failing"], ["Anthropic", "checking"], ["Anthropic", "lit"]);
    expect(turns(faces)).toEqual([0, 0, 1, 1, 2]);
  });

  it("doesn't flip when a check comes back with the same result", () => {
    expect(turns(run(["connected", "lit"], ["connected", "checking"], ["connected", "lit"]))).toEqual([0, 0, 0]);
  });

  // The board's queries answer one after another as the page loads: the LLM Provider's row may
  // read "Anthropic · no key" until Shared AI's answer says it is the server's. None of that flips.
  it("doesn't flip while the board is still loading, but takes what it shows", () => {
    let face = settingsRowFace(undefined, { value: "Anthropic · no key", lamp: "unlit" }, 0, true);
    face = settingsRowFace(face, { value: "Server's, through Shared AI", lamp: "lit" }, 0, true);
    expect(face).toMatchObject({ value: "Server's, through Shared AI", lamp: "lit", turn: 0 });
    expect(settingsRowFace(face, { value: "Server's, through Shared AI", lamp: "lit" }, 0, false).turn).toBe(0);
  });

  it("keeps the same face when nothing it shows changed", () => {
    const face = settingsRowFace(undefined, { value: "on", lamp: "lit" }, 0);
    expect(settingsRowFace(face, { value: "on", lamp: "lit" }, 0)).toBe(face);
  });

  it("flips when the value changes after it has loaded (a Broker's connection, a passkey added)", () => {
    expect(turns(run(["not checked yet", "lit"], ["connected", "lit"], ["connected", "lit"]))).toEqual([0, 1, 1]);
  });
});
