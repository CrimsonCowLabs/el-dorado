"use client";

import { useState } from "react";
import type { PluginSetupGuide } from "../../lib/pluginsPage";

type Props = {
  pluginId: string;
  guide: PluginSetupGuide;
};

const MARKS = { done: "✓", todo: "○", info: "·" } as const;
const MARK_CLASS = { done: "up", todo: "needs-setup", info: "dim" } as const;
const MARK_LABEL = { done: "done", todo: "not done yet", info: "" } as const;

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
      <div className="flex items-center justify-between gap-2">
        <h3 id={headingId} className="amber text-[11px] uppercase">
          Setup
        </h3>
        {guide.complete && (
          <button
            type="button"
            className="dim underline"
            aria-expanded
            aria-controls={stepsId}
            onClick={() => setExpanded(false)}
          >
            hide steps
          </button>
        )}
      </div>
      <ol id={stepsId} className="flex flex-col gap-1">
        {guide.steps.map((step) => (
          <li key={step.number} data-step={step.tick} className="flex gap-2">
            <span aria-hidden="true" className={`${MARK_CLASS[step.tick]} w-3 shrink-0 text-center`}>
              {MARKS[step.tick]}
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
              {MARK_LABEL[step.tick] && <span className="sr-only"> ({MARK_LABEL[step.tick]})</span>}
            </span>
          </li>
        ))}
      </ol>
    </section>
  );
}
