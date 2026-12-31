"use client";

import { useEffect, useRef, useState } from "react";
import type { ChartOverlayInfo, ChartOverlayLevels } from "../../lib/chartOverlaysApi";
import type { OverlaySettings } from "../../lib/chartState";

/**
 * The chart's Overlays menu (#164), under the Overlays button in the top bar: each registered Chart
 * Overlay (the core's, and each switched-on Plugin's; never one of a Plugin that isn't installed or
 * is off), turned on or off for this chart. One whose events couldn't be had says why beside it. A
 * levels Overlay that is on (#192), such as the Options Levels, lists its parts under it, each
 * switched on and off, and its setting (the expiry) to pick from the values its answer offers, the
 * default first. A click elsewhere or Escape closes it; Escape then goes no further, so it doesn't
 * also restore a maximized chart.
 */
export default function ChartOverlaysMenu({
  on,
  infos,
  listError,
  errors,
  onToggle,
  settings,
  levels,
  onTogglePart,
  onChoose,
}: {
  /** The keys turned on for this chart. */
  on: readonly string[];
  /** Every Chart Overlay usable now; undefined until the server has listed them. */
  infos: readonly ChartOverlayInfo[] | undefined;
  /** Why the server couldn't list them, if it couldn't. */
  listError: string | null;
  /** Why an overlay that is on has no events now, by key. */
  errors: ReadonlyMap<string, string>;
  onToggle: (key: string) => void;
  /** A levels Overlay's settings on this chart. */
  settings: (key: string) => OverlaySettings;
  /** A levels Overlay's latest answer, by key, for the values its setting can take. */
  levels: ReadonlyMap<string, ChartOverlayLevels>;
  onTogglePart: (key: string, part: string) => void;
  /** A value picked for a levels Overlay's setting, or undefined for its default. */
  onChoose: (key: string, choice: string | undefined) => void;
}) {
  const [open, setOpen] = useState(false);
  const rootRef = useRef<HTMLDivElement>(null);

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

  const shown = (infos ?? []).filter((i) => on.includes(i.key)).length;
  return (
    <div className="chart-menu-root" ref={rootRef}>
      <button
        type="button"
        className={`chart-btn ${open ? "active" : ""}`}
        aria-haspopup="menu"
        aria-expanded={open}
        title="Mark earnings, insider and Congress trades and other events on the chart, or draw Options Levels"
        onClick={() => setOpen((o) => !o)}
      >
        Overlays{shown > 0 ? ` ${shown}` : ""}
      </button>
      {open && (
        <div className="chart-menu chart-overlays" role="menu" aria-label="Chart Overlays">
          {listError && <div className="chart-indicators-note down">Overlays unavailable: {listError}</div>}
          {!listError && !infos && <div className="chart-indicators-note">Loading…</div>}
          {infos?.map((info) => {
            const checked = on.includes(info.key);
            const error = checked ? errors.get(info.key) : undefined;
            const item = (
              <button
                key={info.key}
                type="button"
                role="menuitemcheckbox"
                aria-checked={checked}
                className={`chart-menu-item chart-overlays-item ${checked ? "active" : ""}`}
                title={info.description ?? info.name}
                onClick={() => onToggle(info.key)}
              >
                <span className="chart-overlays-marker" style={{ background: info.color }} aria-hidden="true">
                  {info.label}
                </span>
                <span className="chart-overlays-name">{info.name}</span>
                {error && (
                  <span className="chart-overlays-error down" title={error}>
                    unavailable
                  </span>
                )}
              </button>
            );
            if (!checked || info.kind !== "levels") return item;
            const { choice, off } = settings(info.key);
            const answer = levels.get(info.key);
            // The one saved stays listed though the answer no longer offers it (an expiry passed).
            const choices = answer ? [...answer.choices] : [];
            if (choice !== undefined && !choices.includes(choice)) choices.unshift(choice);
            return (
              <div key={info.key} className="chart-overlays-group" role="group" aria-label={`${info.name} settings`}>
                {item}
                {info.choiceName && (
                  <label className="chart-overlays-choice">
                    <span>{info.choiceName}</span>
                    <select
                      className="chart-select"
                      aria-label={`${info.name} ${info.choiceName.toLowerCase()}`}
                      value={choice ?? ""}
                      onChange={(e) => onChoose(info.key, e.target.value === "" ? undefined : e.target.value)}
                    >
                      <option value="">{choice === undefined && answer?.choice ? `Nearest (${answer.choice})` : "Nearest"}</option>
                      {choices.map((c) => (
                        <option key={c} value={c}>
                          {c}
                        </option>
                      ))}
                    </select>
                  </label>
                )}
                {info.parts?.map((part) => {
                  const partOn = !off.includes(part.id);
                  return (
                    <button
                      key={part.id}
                      type="button"
                      role="menuitemcheckbox"
                      aria-checked={partOn}
                      className={`chart-menu-item chart-overlays-part ${partOn ? "active" : ""}`}
                      onClick={() => onTogglePart(info.key, part.id)}
                    >
                      {part.name}
                    </button>
                  );
                })}
              </div>
            );
          })}
        </div>
      )}
    </div>
  );
}
