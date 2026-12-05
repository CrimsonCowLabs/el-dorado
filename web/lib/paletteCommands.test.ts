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

  it("stays out of the way of short ticker searches", () => {
    expect(matchPaletteCommands("SE")).toEqual([]);
    expect(matchPaletteCommands("AAPL")).toEqual([]);
  });
});
