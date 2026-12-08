// The ⓘ help popover beside a field on the Plugins page (#253), kept free of React so its
// opening and closing can be tested without a DOM. A click on the ⓘ, or Enter/Space with it
// focused, opens or closes it; Escape or a click elsewhere closes it. Hover never opens it.

export type HelpPopoverEvent =
  /** A click on the ⓘ. */
  | { type: "click" }
  /** A click anywhere outside the ⓘ and its popover. */
  | { type: "click-outside" }
  /** A key pressed with the ⓘ focused (Escape: anywhere on the page while it's open). */
  | { type: "key"; key: string };

const TOGGLE_KEYS = new Set(["Enter", " "]);

/** Whether the popover is open after `event`. */
export function helpPopoverEvent(open: boolean, event: HelpPopoverEvent): boolean {
  switch (event.type) {
    case "click":
      return !open;
    case "click-outside":
      return false;
    case "key":
      if (TOGGLE_KEYS.has(event.key)) return !open;
      if (event.key === "Escape") return false;
      return open;
  }
}

/** A key on the ⓘ: whether the popover is open after it, and whether the ⓘ took the key, so
 * its default (the button's own click for Enter/Space) should be prevented. */
export function helpPopoverKeyEvent(open: boolean, key: string): { open: boolean; handled: boolean } {
  const handled = TOGGLE_KEYS.has(key) || (key === "Escape" && open);
  return { open: helpPopoverEvent(open, { type: "key", key }), handled };
}

/** The popover's id, named after its field's control, which points at it with aria-describedby. */
export function helpPopoverId(controlId: string): string {
  return `${controlId}-help`;
}
