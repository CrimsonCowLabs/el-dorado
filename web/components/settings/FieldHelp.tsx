"use client";

import { useEffect, useRef, useState } from "react";
import { helpPopoverEvent, helpPopoverId, helpPopoverKeyEvent } from "../../lib/helpPopover";

type Props = {
  /** The id of the field's control, which should point at helpPopoverId(controlId) with aria-describedby. */
  controlId: string;
  /** The field's label, naming the ⓘ ("About <label>"). */
  label: string;
  /** The field's `description`. Blank draws nothing. */
  description: string;
};

/**
 * The ⓘ beside a field on the Plugins page (#253): a click, or Enter/Space with it focused,
 * opens a popover with the field's description; Escape or a click elsewhere closes it. Hover
 * never opens it. The popover is always in the markup (hidden while closed) so that the field's
 * control and the ⓘ can name it as their description for screen readers.
 *
 * The popover spans its nearest positioned ancestor, which the caller makes the field itself
 * (`relative`), so it is never wider than the field and stays within a narrow screen.
 */
export default function FieldHelp({ controlId, label, description }: Props) {
  const [open, setOpen] = useState(false);
  const ref = useRef<HTMLSpanElement>(null);
  const id = helpPopoverId(controlId);

  useEffect(() => {
    if (!open) return;
    const onPointerDown = (e: PointerEvent) => {
      if (!ref.current?.contains(e.target as Node)) setOpen((o) => helpPopoverEvent(o, { type: "click-outside" }));
    };
    // Escape closes it wherever focus has gone; the ⓘ handles its own keys below.
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape") setOpen((o) => helpPopoverEvent(o, { type: "key", key: e.key }));
    };
    document.addEventListener("pointerdown", onPointerDown);
    document.addEventListener("keydown", onKeyDown);
    return () => {
      document.removeEventListener("pointerdown", onPointerDown);
      document.removeEventListener("keydown", onKeyDown);
    };
  }, [open]);

  if (!description.trim()) return null;
  return (
    <span ref={ref}>
      <button
        type="button"
        className="dim px-1 leading-none hover:text-[var(--amber)] focus-visible:text-[var(--amber)]"
        aria-label={`About ${label}`}
        aria-expanded={open}
        aria-controls={id}
        aria-describedby={id}
        onClick={() => setOpen((o) => helpPopoverEvent(o, { type: "click" }))}
        onKeyDown={(e) => {
          const next = helpPopoverKeyEvent(open, e.key);
          if (!next.handled) return;
          // Enter/Space would also click the button, toggling it twice.
          e.preventDefault();
          e.stopPropagation();
          setOpen(next.open);
        }}
        onKeyUp={(e) => {
          // Some browsers click a button on Space's keyup even when its keydown was prevented.
          if (e.key === " ") e.preventDefault();
        }}
      >
        ⓘ
      </button>
      <span
        id={id}
        role="tooltip"
        hidden={!open}
        className="absolute left-0 right-0 top-full z-20 mt-1 block border border-[var(--border)] bg-[var(--panel)] p-2 font-normal normal-case text-[var(--text)]"
      >
        {description}
      </span>
    </span>
  );
}
