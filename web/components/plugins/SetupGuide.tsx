"use client";

import { useState } from "react";
import SetupStepAction from "./SetupStepAction";
import type { PluginSetupGuide, PluginSetupTick } from "../../lib/pluginsPage";
import type { SettingsLamp } from "../../lib/settingsBoard";

type Props = {
  pluginId: string;
  guide: PluginSetupGuide;
  /** Whether the Plugin is switched on: while it is off its routes answer 404, so its steps'
   * buttons wait. */
  enabled?: boolean;
};

/** How each tick shows (#92): the board's lamp, lit for done, unlit for to do and red for failed,
 * and what a screen reader hears instead. An informational step has no lamp, only its place. */
const TICKS: Record<PluginSetupTick, { lamp: SettingsLamp | null; label: string }> = {
  done: { lamp: "lit", label: "done" },
  todo: { lamp: "unlit", label: "not done yet" },
  failed: { lamp: "failing", label: "failed" },
  info: { lamp: null, label: "" },
};

/**
 * A Plugin's setup steps (Plugin API 2.4.0, #42), at the top of its pane, switched on or off:
 * numbered, in no forced order, each ticked by the server from saved values or the connection
 * (nobody ticks one here) and shown with the board's lamps, with a step's `url` as **Open ↗**
 * after its sentence, rendered by the core in a new tab, and its `action` (Plugin API 2.8.0, #124)
 * as a button under it. Once every step that can tick has, it
 * collapses to one line, a lit lamp and "Setup complete — show steps", which expands it again.
 * Its lamps take their colours from settingsBoard.css, so it draws right only inside the Settings
 * board (a Plugin's or a Broker's panel), where it is rendered today.
 */
export default function SetupGuide({ pluginId, guide, enabled = true }: Props) {
  const [expanded, setExpanded] = useState(false);
  const stepsId = `plugin-${pluginId}-setup-steps`;
  if (guide.complete && !expanded) {
    return (
      <div data-setup-guide="complete" className="settings-setup-line">
        <span className="so-lamp" data-lamp="lit" aria-hidden="true" />
        <span>
          <span className="up">Setup complete</span> —{" "}
          <button
            type="button"
            className="dim underline"
            aria-expanded={false}
            aria-controls={stepsId}
            onClick={() => setExpanded(true)}
          >
            show steps
          </button>
        </span>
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
        {guide.steps.map((step) => {
          const { lamp, label } = TICKS[step.tick];
          return (
            <li key={step.number} data-step={step.tick} className="settings-setup-line">
              {/* An informational step keeps the lamp's place, so every sentence lines up */}
              <span className="so-lamp" data-lamp={lamp ?? undefined} data-no-lamp={lamp ? undefined : ""} aria-hidden="true" />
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
                {label && <span className="sr-only"> ({label})</span>}
                {step.action && <SetupStepAction pluginId={pluginId} action={step.action} enabled={enabled} />}
              </span>
            </li>
          );
        })}
      </ol>
    </section>
  );
}
