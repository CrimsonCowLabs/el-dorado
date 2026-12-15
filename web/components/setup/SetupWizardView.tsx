"use client";

import Link from "next/link";
import type { ReactNode, Ref, KeyboardEvent } from "react";
import SettingField from "../settings/SettingField";
import { settingsHref } from "../../lib/settingsPage";
import { pluginsNote, stepFields, wizardSteps, type InstalledPlugin, type WizardStep } from "../../lib/setupWizard";
import { signsIn, type SettingsDraft, type SettingView } from "../../lib/settingsForm";

export type SetupWizardViewProps = {
  step: WizardStep;
  /** Undefined while GET /api/settings loads (or if it failed; see loadError). */
  settings: SettingView[] | undefined;
  loadError?: string | null;
  draft: SettingsDraft;
  onChange: (name: string, value: string | null | undefined) => void;
  /** The chosen Active Provider (the draft's, else the saved one). */
  provider: string;
  aiSkipped: boolean;
  /** Whether the User is an Admin (true unless said otherwise). Anyone else sets up their own LLM
   * Provider (#69) but skips the server's market data step (#64). */
  admin?: boolean;
  /** The installed Plugins, for the last step's line about the Plugins command (eodgooch/OpenTerminal#255). Undefined
   * while they load (or if they can't), which shows no line, as none installed does. */
  plugins?: readonly InstalledPlugin[];
  /** Shown under the connection step's fields: the wizard passes <TestConnection />. */
  connectionTest?: ReactNode;
  /** Shown on the connection step in place of a key field when the chosen provider signs in to
   * an account (OpenAI Codex, ADR-0014): the wizard passes <ChatGptSignIn />, as Settings does. */
  providerSignIn?: ReactNode;
  saving?: boolean;
  saveError?: string | null;
  /** Shown after a failed Test connection. It never blocks Next. */
  testWarning?: string | null;
  /** Next, or Finish on the last page. Also what Enter does. */
  onNext: () => void;
  onBack: () => void;
  /** Skip setup: sets the marker and closes, like Finish. Also what Esc does. */
  onSkip: () => void;
  onSkipAi: () => void;
  /** "Take the tour" on the last page. Without it the button is disabled. */
  onTakeTour?: () => void;
  dialogRef?: Ref<HTMLDivElement>;
  onKeyDown?: (e: KeyboardEvent<HTMLDivElement>) => void;
};

const NEXT_LABEL: Record<WizardStep, string> = {
  welcome: "Get started",
  provider: "Next",
  connection: "Next",
  finnhub: "Next",
  done: "Finish",
};

/**
 * The Setup Wizard's markup (ADR-0010, eodgooch/OpenTerminal#174), one step at a time. It holds no state: the
 * SetupWizard container owns the step, the draft and the saves. Each step is a form, so
 * Enter moves on; Tab moves between its fields and buttons, and Esc skips setup.
 */
export default function SetupWizardView(props: SetupWizardViewProps) {
  const { step, settings, loadError, provider, aiSkipped, admin = true, saving, saveError, testWarning } = props;
  const steps = wizardSteps({ provider, aiSkipped, admin });
  const position = steps.indexOf(step) + 1;
  // Fields need the settings; the welcome and last pages don't.
  const waiting = stepFields(step, provider).length > 0 && !settings;

  return (
    <div className="fixed inset-0 z-[60] bg-black/90 flex items-center justify-center">
      <div
        ref={props.dialogRef}
        role="dialog"
        aria-modal="true"
        aria-labelledby="setup-wizard-title"
        className="w-[560px] max-h-[90vh] flex flex-col bg-[var(--panel)] border border-[var(--amber-dim)] text-[12px]"
        onKeyDown={props.onKeyDown}
      >
        <div className="panel-title flex justify-between items-center">
          <span>SETUP</span>
          <span className="dim">
            Step {position} of {steps.length}
          </span>
        </div>
        <form
          className="flex flex-col flex-1 overflow-hidden"
          onSubmit={(e) => {
            e.preventDefault();
            if (!saving && !waiting) props.onNext();
          }}
        >
          <div className="p-4 overflow-auto flex-1 flex flex-col gap-3">
            <StepBody {...props} />
            {waiting && (loadError ? <div className="down">Couldn&apos;t load settings: {loadError}</div> : <div className="dim">Loading settings…</div>)}
          </div>
          <div className="flex items-center gap-2 px-3 py-2 border-t border-[var(--border)]">
            <span className="flex-1 dim">
              {saveError ? (
                <span className="down" role="alert">
                  Couldn&apos;t save: {saveError}
                </span>
              ) : testWarning && step === "connection" ? (
                <span className="amber" role="alert">
                  ⚠ {testWarning}
                </span>
              ) : (
                "Enter to continue · Esc to skip setup"
              )}
            </span>
            {step !== "done" && (
              <button type="button" className="term-btn" onClick={props.onSkip}>
                Skip setup
              </button>
            )}
            {step !== "welcome" && (
              <button type="button" className="term-btn" onClick={props.onBack} disabled={saving}>
                Back
              </button>
            )}
            <button type="submit" className="term-btn amber" data-wizard-primary disabled={saving || waiting}>
              {saving ? "Saving…" : step === "done" && props.onTakeTour ? "Not now" : NEXT_LABEL[step]}
            </button>
          </div>
        </form>
      </div>
    </div>
  );
}

function Fields({ step, settings, draft, onChange, provider }: SetupWizardViewProps) {
  if (!settings) return null;
  const byName = new Map(settings.map((s) => [s.name, s]));
  return (
    <>
      {stepFields(step, provider)
        .map((name) => byName.get(name))
        .filter((s): s is SettingView => s !== undefined)
        .map((s) => (
          <SettingField
            key={s.name}
            setting={s}
            draft={draft[s.name]}
            onChange={(v) => onChange(s.name, v)}
          />
        ))}
    </>
  );
}

function StepTitle({ children }: { children: ReactNode }) {
  return (
    <h2 id="setup-wizard-title" className="amber text-[14px] font-bold">
      {children}
    </h2>
  );
}

function StepBody(props: SetupWizardViewProps) {
  switch (props.step) {
    case "welcome":
      if (props.admin === false) {
        return (
          <>
            <StepTitle>Welcome to El Dorado</StepTitle>
            <p>Your account is ready. A quick step or two sets up your own AI assistant, and it&apos;s optional. Market data is set up by an Admin.</p>
            <p className="dim">Your own settings, such as your LLM Provider, passkeys and Trading Switch, are on the Settings page (its tab in the top bar).</p>
          </>
        );
      }
      return (
        <>
          <StepTitle>Welcome to El Dorado</StepTitle>
          <p>A few quick steps set up the AI assistant and market data. Every step is optional.</p>
          <p className="dim">
            You can change any of this later on the Settings page (its tab in the top bar). A value already set by an environment
            variable shows as “set by environment” and can only be changed there.
          </p>
        </>
      );
    case "provider":
      return (
        <>
          <StepTitle>Choose an LLM Provider</StepTitle>
          <p className="dim">The AI assistant answers questions about markets and your portfolio through this provider.</p>
          <Fields {...props} />
          <div>
            <button type="button" className="term-btn" onClick={props.onSkipAi}>
              Skip AI for now
            </button>
          </div>
        </>
      );
    case "connection":
      return (
        <>
          <StepTitle>Connect to your LLM Provider</StepTitle>
          {signsIn(props.provider) && props.providerSignIn}
          <Fields {...props} />
          {props.connectionTest}
        </>
      );
    case "finnhub":
      return (
        <>
          <StepTitle>Market data (optional)</StepTitle>
          <p className="dim">
            El Dorado works without a key. A free Finnhub key adds Finnhub quotes and news.
          </p>
          <Fields {...props} />
        </>
      );
    case "done": {
      const admin = props.admin !== false;
      // Every User sets up their own AI (#69), but only an Admin switches Plugins (#64).
      const aiOff = props.aiSkipped || props.provider === "none";
      const note = admin ? pluginsNote(props.plugins) : null;
      return (
        <>
          <StepTitle>Here’s what you can do</StepTitle>
          <ul className="flex flex-col gap-2 list-disc pl-5">
            <li>
              <span className="amber">Add a portfolio:</span> add the Portfolio widget from the sidebar, then record
              your Transactions.
            </li>
            <li>
              <span className="amber">The chart:</span> search any symbol with ⌘K / Ctrl+K. Linked widgets follow
              the symbol on the chart.
            </li>
            <li>
              <span className="amber">Ask the AI:</span>{" "}
              {aiOff ? (
                <>
                  set up an LLM Provider in{" "}
                  {/* Leaving for the Settings page finishes setup, as Finish does. */}
                  <Link href={settingsHref("ai")} className="amber underline" onClick={props.onSkip}>
                    Settings
                  </Link>{" "}
                  whenever you&apos;re ready, then add the AI Assistant widget.
                </>
              ) : (
                "add the AI Assistant widget from the sidebar and ask about a symbol or your portfolio."
              )}
            </li>
          </ul>
          {note && (
            <p className="dim">
              Add-ons such as {note.names}{" "}
              {note.namesOff ? "are off until you switch them on" : "are switched on and off with the Plugins command"}:
              press Ctrl+K (⌘K on a Mac) and run <span className="amber">Plugins</span>.
            </p>
          )}
          {/* Terminal passes onTakeTour (eodgooch/OpenTerminal#175); without it this stays a disabled placeholder. */}
          <div className="flex items-center gap-2">
            <button type="button" className="term-btn" onClick={props.onTakeTour} disabled={!props.onTakeTour}>
              Take the tour
            </button>
            {!props.onTakeTour && <span className="dim">The guided tour is coming soon.</span>}
          </div>
        </>
      );
    }
  }
}
