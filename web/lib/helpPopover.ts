// The ⓘ help popover beside a field on the Plugins page (eodgooch/OpenTerminal#253), kept free of React so its
// opening and closing can be tested without a DOM. A click on the ⓘ, or Enter/Space with it
// focused, opens or closes it; Escape, a click elsewhere or focus moving elsewhere closes it.
// Hover never opens it.

export type HelpPopoverEvent =
  /** A click on the ⓘ. */
  | { type: "click" }
  /** A click, or focus, landing outside the ⓘ and its popover. */
  | { type: "outside" }
  /** A key: Enter/Space with the ⓘ focused, or Escape anywhere on the page. */
  | { type: "key"; key: string };

const TOGGLE_KEYS = new Set(["Enter", " "]);

/** Whether the popover is open after `event`. */
export function nextHelpPopoverOpen(open: boolean, event: HelpPopoverEvent): boolean {
  switch (event.type) {
    case "click":
      return !open;
    case "outside":
      return false;
    case "key":
      if (TOGGLE_KEYS.has(event.key)) return !open;
      if (event.key === "Escape") return false;
      return open;
  }
}

/** Whether the ⓘ takes a key pressed on it (Enter/Space), so the button's own click for that
 * key should be prevented. Escape is taken by the page-wide listener while it's open. */
export function helpPopoverTakesKey(key: string): boolean {
  return TOGGLE_KEYS.has(key);
}

/** Whether the page-wide listener takes Escape: only while open, leaving it to the page otherwise. */
export function helpPopoverTakesEscape(open: boolean, key: string): boolean {
  return open && key === "Escape";
}

/** Whether a field has anything for its ⓘ to show: a description, or a help page (a Plugin
 * Setting's `helpUrl`, #41). Without either it has no ⓘ. */
export function hasFieldHelp(description: string | undefined, helpUrl: string | undefined): boolean {
  return !!description?.trim() || !!helpUrl;
}

/** The popover's id, named after its field's control, which points at it with aria-describedby. */
export function helpPopoverId(controlId: string): string {
  return `${controlId}-help`;
}
