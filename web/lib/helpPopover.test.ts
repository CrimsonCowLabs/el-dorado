import { describe, expect, it } from "vitest";
import { helpPopoverEvent, helpPopoverId, helpPopoverKeyEvent } from "./helpPopover";

// The ⓘ help popover on the Plugins page (#253): opened by a click, or Enter/Space on the
// focused ⓘ; closed by the same, by Escape, or by a click elsewhere. Never by hover.

describe("helpPopoverEvent", () => {
  it("opens on a click of the ⓘ, and closes on the next", () => {
    expect(helpPopoverEvent(false, { type: "click" })).toBe(true);
    expect(helpPopoverEvent(true, { type: "click" })).toBe(false);
  });

  it("closes on a click elsewhere, and stays closed", () => {
    expect(helpPopoverEvent(true, { type: "click-outside" })).toBe(false);
    expect(helpPopoverEvent(false, { type: "click-outside" })).toBe(false);
  });

  it("opens with Enter or Space on the focused ⓘ, and closes with them again", () => {
    for (const key of ["Enter", " "]) {
      expect(helpPopoverEvent(false, { type: "key", key })).toBe(true);
      expect(helpPopoverEvent(true, { type: "key", key })).toBe(false);
    }
  });

  it("closes with Escape, which never opens it", () => {
    expect(helpPopoverEvent(true, { type: "key", key: "Escape" })).toBe(false);
    expect(helpPopoverEvent(false, { type: "key", key: "Escape" })).toBe(false);
  });

  it("ignores other keys", () => {
    expect(helpPopoverEvent(false, { type: "key", key: "Tab" })).toBe(false);
    expect(helpPopoverEvent(true, { type: "key", key: "a" })).toBe(true);
  });
});

describe("helpPopoverKeyEvent", () => {
  it("takes Enter and Space on the ⓘ itself, so the button's own click doesn't toggle it twice", () => {
    expect(helpPopoverKeyEvent(false, "Enter")).toEqual({ open: true, handled: true });
    expect(helpPopoverKeyEvent(true, " ")).toEqual({ open: false, handled: true });
  });

  it("takes Escape only while open, leaving it to the page otherwise", () => {
    expect(helpPopoverKeyEvent(true, "Escape")).toEqual({ open: false, handled: true });
    expect(helpPopoverKeyEvent(false, "Escape")).toEqual({ open: false, handled: false });
  });

  it("leaves Tab and other keys alone", () => {
    expect(helpPopoverKeyEvent(true, "Tab")).toEqual({ open: true, handled: false });
  });
});

describe("helpPopoverId", () => {
  it("names the popover after its field's control, for the control's aria-describedby", () => {
    expect(helpPopoverId("setting-plugin.example.topic")).toBe("setting-plugin.example.topic-help");
  });
});
