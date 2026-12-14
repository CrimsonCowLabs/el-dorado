"use client";

import { useEffect, useRef, useState } from "react";
import { hasFieldHelp, helpPopoverId, helpPopoverTakesEscape, helpPopoverTakesKey, nextHelpPopoverOpen } from "../../lib/helpPopover";

type Props = {
  /** The id of the field's control, which should point at helpPopoverId(controlId) with aria-describedby. */
  controlId: string;
  /** The field's label, naming the ⓘ ("About <label>"). */
  label: string;
  /** The field's `description`, shown as plain text. Blank with no `helpUrl` draws nothing. */
  description: string;
  /** An `https:` page about the field (a Plugin Setting's `helpUrl`, Plugin API 2.4.0, #41),
   * linked as Learn more ↗ at the bottom of the popover. */
  helpUrl?: string;
};

/**
 * The ⓘ beside a field on the Plugins page (eodgooch/OpenTerminal#253): a click, or Enter/Space with it focused,
 * opens a popover with the field's description (a disclosure: the ⓘ says whether it's
 * expanded); Escape, a click elsewhere or focus moving elsewhere closes it. Hover never opens
 * it. The popover is always in the markup (hidden while closed) so that the field's control and
 * the ⓘ can name it as their description for screen readers.
 *
 * The popover spans its nearest positioned ancestor, which the caller makes the field's label
 * row (`relative`), so it opens just under the ⓘ, is never wider than the field and stays within
 * a narrow screen. Opening it scrolls it into view if it fell below the fold.
 *
 * A field with a `helpUrl` (#41) ends the popover with a **Learn more ↗** link that opens in a
 * new tab; Tab from the open ⓘ reaches it. The description is always plain text: no markup, and
 * no link made from a URL in it.
 */
export default function FieldHelp({ controlId, label, description, helpUrl }: Props) {
  const [open, setOpen] = useState(false);
  const ref = useRef<HTMLSpanElement>(null);
  const buttonRef = useRef<HTMLButtonElement>(null);
  const popoverRef = useRef<HTMLSpanElement>(null);
  const id = helpPopoverId(controlId);

  useEffect(() => {
    if (!open) return;
    popoverRef.current?.scrollIntoView?.({ block: "nearest" });
    const onOutside = (e: Event) => {
      if (!ref.current?.contains(e.target as Node)) setOpen((o) => nextHelpPopoverOpen(o, { type: "outside" }));
    };
    // In the capture phase, so the page's own Escape handlers don't also act on it.
    const onKeyDown = (e: KeyboardEvent) => {
      if (!helpPopoverTakesEscape(true, e.key)) return;
      e.stopPropagation();
      // Closing hides the Learn more link, so focus on it goes back to the ⓘ, not the page.
      if (popoverRef.current?.contains(document.activeElement)) buttonRef.current?.focus();
      setOpen((o) => nextHelpPopoverOpen(o, { type: "key", key: e.key }));
    };
    document.addEventListener("pointerdown", onOutside);
    document.addEventListener("focusin", onOutside);
    window.addEventListener("keydown", onKeyDown, true);
    return () => {
      document.removeEventListener("pointerdown", onOutside);
      document.removeEventListener("focusin", onOutside);
      window.removeEventListener("keydown", onKeyDown, true);
    };
  }, [open]);

  if (!hasFieldHelp(description, helpUrl)) return null;
  return (
    <span ref={ref}>
      <button
        ref={buttonRef}
        type="button"
        className="dim px-1 leading-none hover:text-[var(--amber)] focus-visible:text-[var(--amber)]"
        aria-label={`About ${label}`}
        aria-expanded={open}
        aria-controls={id}
        aria-describedby={id}
        onClick={() => setOpen((o) => nextHelpPopoverOpen(o, { type: "click" }))}
        onKeyDown={(e) => {
          if (!helpPopoverTakesKey(e.key)) return;
          // Enter/Space would also click the button, toggling it twice.
          e.preventDefault();
          setOpen((o) => nextHelpPopoverOpen(o, { type: "key", key: e.key }));
        }}
        onKeyUp={(e) => {
          // Some browsers click a button on Space's keyup even when its keydown was prevented.
          if (e.key === " ") e.preventDefault();
        }}
      >
        ⓘ
      </button>
      <span
        ref={popoverRef}
        id={id}
        hidden={!open}
        className="absolute left-0 right-0 top-full z-20 mt-1 block border border-[var(--border)] bg-[var(--panel)] p-2 font-normal normal-case text-[var(--text)]"
      >
        {description}
        {helpUrl && (
          <a
            href={helpUrl}
            target="_blank"
            rel="noopener noreferrer"
            className={`${description.trim() ? "mt-1 " : ""}block amber underline`}
          >
            Learn more ↗
          </a>
        )}
      </span>
    </span>
  );
}
