"use client";

import { useState } from "react";
import type { PluginSetupGuide } from "../../lib/pluginsPage";

type Props = {
  pluginId: string;
  guide: PluginSetupGuide;
};

/** How each tick shows: its mark, the mark's colour, and what a screen reader hears instead. */
const TICKS = {
  done: { mark: "✓", className: "up", label: "done" },
  todo: { mark: "○", className: "needs-setup", label: "not done yet" },
  info: { mark: "·", className: "dim", label: "" },
} as const;

/**
 * A Plugin's setup steps (Plugin API 2.4.0, #42), at the top of its pane, switched on or off:
 * numbered, in no forced order, each ticked by the server from saved values or the connection
 * (nobody ticks one here), with a step's `url` as **Open ↗** after its sentence, rendered by the
 * core in a new tab. Once every step that can tick has, it collapses to one line, "Setup
 * complete ✓ — show steps", which expands it again.
 */
export default function SetupGuide({ pluginId, guide }: Props) {
  const [expanded, setExpanded] = useState(false);
  const stepsId = `plugin-${pluginId}-setup-steps`;
  if (guide.complete && !expanded) {
    return (
      <div data-setup-guide="complete">
        <span className="up">Setup complete ✓</span> —{" "}
        <button
          type="button"
          className="dim underline"
          aria-expanded={false}
          aria-controls={stepsId}
          onClick={() => setExpanded(true)}
        >
          show steps
        </button>
      </div>
    );
  }
  const headingId = `plugin-${pluginId}-setup-heading`;
  return (
    <section data-setup-guide="steps" aria-labelledby={headingId} className="flex flex-col gap-1 border border-[var(--border)] p-2">
      <h3 id={headingId} className="amber text-[11px] uppercase">
        Setup
      </h3>
      <ol id={stepsId} className="flex flex-col gap-1">
        {guide.steps.map((step) => (
          <li key={step.number} data-step={step.tick} className="flex gap-2">
            <span aria-hidden="true" className={`${TICKS[step.tick].className} w-3 shrink-0 text-center`}>
              {TICKS[step.tick].mark}
            </span>
            <span>
              {step.number}. {step.text}
              {step.url && (
                <>
                  {" "}
                  <a href={step.url} target="_blank" rel="noopener noreferrer" className="dim underline">
                    Open ↗
                  </a>
                </>
              )}
              {TICKS[step.tick].label && <span className="sr-only"> ({TICKS[step.tick].label})</span>}
            </span>
          </li>
        ))}
      </ol>
    </section>
  );
}
