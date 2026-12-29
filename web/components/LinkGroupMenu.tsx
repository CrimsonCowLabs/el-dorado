"use client";

import { useEffect, useRef, useState } from "react";
import { readChartState } from "../lib/chartState";
import {
  LINK_GROUP_COLOR,
  LINK_GROUP_NAME,
  LINK_GROUPS,
  linkSync,
  widgetLink,
  type LinkGroup,
  type LinkSync,
} from "../lib/linkGroups";
import { useTerminal, type WidgetInstance } from "../store/terminal";

const SYNC_LABEL: Record<keyof LinkSync, string> = { interval: "Bar Interval", crosshair: "Crosshair", time: "Time scroll" };

/**
 * A symbol-aware widget's link group (#167), in its title bar: the ⛓ in its group's colour (dim
 * in none), opening a menu of the groups, and for a chart in a group what the group's charts
 * share besides the symbol. A click elsewhere or Escape closes it; Escape then goes no further, so
 * it doesn't also restore a maximized widget.
 */
export default function LinkGroupMenu({ widget }: { widget: WidgetInstance }) {
  const group = widgetLink(widget);
  const sync = useTerminal((s) => linkSync(s.linkGroups, group));
  const setWidgetLink = useTerminal((s) => s.setWidgetLink);
  const setLinkSync = useTerminal((s) => s.setLinkSync);
  const [open, setOpen] = useState(false);
  const rootRef = useRef<HTMLSpanElement>(null);

  useEffect(() => {
    if (!open) return;
    const onDown = (e: MouseEvent) => {
      if (!rootRef.current?.contains(e.target as Node)) setOpen(false);
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== "Escape") return;
      e.preventDefault();
      e.stopPropagation();
      setOpen(false);
    };
    document.addEventListener("mousedown", onDown);
    // Capture, so this runs before the Workspace's own Escape (restore) listener.
    window.addEventListener("keydown", onKey, true);
    return () => {
      document.removeEventListener("mousedown", onDown);
      window.removeEventListener("keydown", onKey, true);
    };
  }, [open]);

  const name = group ? LINK_GROUP_NAME[group] : "none";
  const pick = (g: LinkGroup | null) => setWidgetLink(widget.id, g);
  return (
    <span className="link-menu-root" ref={rootRef} onMouseDown={(e) => e.stopPropagation()}>
      <button
        type="button"
        aria-label={`Link group: ${name}`}
        aria-haspopup="menu"
        aria-expanded={open}
        title={group ? `In the ${name} link group (click to change)` : "In no link group (click to link)"}
        onClick={() => setOpen((o) => !o)}
        className={group ? "" : "dim"}
        style={group ? { color: LINK_GROUP_COLOR[group] } : undefined}
      >
        ⛓
      </button>
      {open && (
        <span className="link-menu" role="menu" aria-label="Link group">
          <span className="link-menu-groups">
            <button
              type="button"
              role="menuitemradio"
              aria-checked={group === null}
              aria-label="No link group"
              title="No link group: its own symbol"
              className={`link-menu-swatch link-menu-none ${group === null ? "active" : ""}`}
              onClick={() => pick(null)}
            >
              ✕
            </button>
            {LINK_GROUPS.map((g) => (
              <button
                key={g}
                type="button"
                role="menuitemradio"
                aria-checked={group === g}
                aria-label={LINK_GROUP_NAME[g]}
                title={LINK_GROUP_NAME[g]}
                className={`link-menu-swatch ${group === g ? "active" : ""}`}
                style={{ background: LINK_GROUP_COLOR[g] }}
                onClick={() => pick(g)}
              />
            ))}
          </span>
          {group && sync && widget.type === "chart" && (
            <>
              <span className="link-menu-head">The group&apos;s charts share</span>
              {(Object.keys(SYNC_LABEL) as Array<keyof LinkSync>).map((key) => (
                <button
                  key={key}
                  type="button"
                  role="menuitemcheckbox"
                  aria-checked={sync[key]}
                  className={`link-menu-item ${sync[key] ? "active" : ""}`}
                  onClick={() =>
                    // Turned on here, the Bar Interval is this chart's, for the others to take.
                    setLinkSync(group, { [key]: !sync[key] }, key === "interval" ? readChartState(widget.state).interval : undefined)
                  }
                >
                  <span aria-hidden="true">{sync[key] ? "☑" : "☐"}</span> {SYNC_LABEL[key]}
                </button>
              ))}
            </>
          )}
        </span>
      )}
    </span>
  );
}
