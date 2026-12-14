import { describe, expect, it } from "vitest";
import { hasFieldHelp, helpPopoverId, helpPopoverTakesEscape, helpPopoverTakesKey, nextHelpPopoverOpen } from "./helpPopover";

describe("hasFieldHelp", () => {
  it("is true for a description, a help page (#41) or both, and false for neither or only blanks", () => {
    expect(hasFieldHelp("What it is.", undefined)).toBe(true);
    expect(hasFieldHelp("", "https://example.com/help")).toBe(true);
    expect(hasFieldHelp(undefined, "https://example.com/help")).toBe(true);
    expect(hasFieldHelp("   ", undefined)).toBe(false);
    expect(hasFieldHelp(undefined, undefined)).toBe(false);
  });
});

// The ⓘ help popover on the Plugins page (eodgooch/OpenTerminal#253): opened by a click, or Enter/Space on the
// focused ⓘ; closed by the same, by Escape, or by a click or focus elsewhere. Never by hover.

describe("nextHelpPopoverOpen", () => {
  it("opens on a click of the ⓘ, and closes on the next", () => {
    expect(nextHelpPopoverOpen(false, { type: "click" })).toBe(true);
    expect(nextHelpPopoverOpen(true, { type: "click" })).toBe(false);
  });

  it("closes on a click or focus elsewhere, and stays closed", () => {
    expect(nextHelpPopoverOpen(true, { type: "outside" })).toBe(false);
    expect(nextHelpPopoverOpen(false, { type: "outside" })).toBe(false);
  });

  it("opens with Enter or Space on the focused ⓘ, and closes with them again", () => {
    for (const key of ["Enter", " "]) {
      expect(nextHelpPopoverOpen(false, { type: "key", key })).toBe(true);
      expect(nextHelpPopoverOpen(true, { type: "key", key })).toBe(false);
    }
  });

  it("closes with Escape, which never opens it", () => {
    expect(nextHelpPopoverOpen(true, { type: "key", key: "Escape" })).toBe(false);
    expect(nextHelpPopoverOpen(false, { type: "key", key: "Escape" })).toBe(false);
  });

  it("ignores other keys", () => {
    expect(nextHelpPopoverOpen(false, { type: "key", key: "Tab" })).toBe(false);
    expect(nextHelpPopoverOpen(true, { type: "key", key: "a" })).toBe(true);
  });
});

describe("helpPopoverTakesKey", () => {
  it("takes Enter and Space on the ⓘ itself, so the button's own click doesn't toggle it twice", () => {
    expect(helpPopoverTakesKey("Enter")).toBe(true);
    expect(helpPopoverTakesKey(" ")).toBe(true);
  });

  it("leaves Tab, Escape and other keys alone", () => {
    expect(helpPopoverTakesKey("Tab")).toBe(false);
    expect(helpPopoverTakesKey("Escape")).toBe(false);
  });
});

describe("helpPopoverTakesEscape", () => {
  it("takes Escape only while open, leaving it to the page otherwise", () => {
    expect(helpPopoverTakesEscape(true, "Escape")).toBe(true);
    expect(helpPopoverTakesEscape(false, "Escape")).toBe(false);
    expect(helpPopoverTakesEscape(true, "Enter")).toBe(false);
  });
});

describe("helpPopoverId", () => {
  it("names the popover after its field's control, for the control's aria-describedby", () => {
    expect(helpPopoverId("setting-plugin.example.topic")).toBe("setting-plugin.example.topic-help");
  });
});
