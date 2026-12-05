import { describe, expect, it } from "vitest";
import { matchPaletteCommands } from "./paletteCommands";

describe("matchPaletteCommands", () => {
  it("offers no command before anything is typed, so Enter on an empty palette does nothing", () => {
    expect(matchPaletteCommands("")).toEqual([]);
  });

  it("finds Settings by typing the start of its name, in any case", () => {
    expect(matchPaletteCommands("sett").map((c) => c.id)).toEqual(["settings"]);
    expect(matchPaletteCommands("  SETTINGS ").map((c) => c.id)).toEqual(["settings"]);
  });

  it("finds Take the tour by typing the start of its name", () => {
    expect(matchPaletteCommands("take").map((c) => c.id)).toEqual(["tour"]);
    expect(matchPaletteCommands("Take the tour").map((c) => c.id)).toEqual(["tour"]);
    expect(matchPaletteCommands("TA")).toEqual([]);
  });

  it("stays out of the way of short ticker searches", () => {
    expect(matchPaletteCommands("SE")).toEqual([]);
    expect(matchPaletteCommands("AAPL")).toEqual([]);
  });
});
