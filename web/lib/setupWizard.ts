// The Setup Wizard's step logic (ADR-0010, "The Setup Wizard and how a first run is
// detected", #174), kept free of React. Its fields come from settingsFieldsFor, the same
// list the Settings modal's main section shows, so the two can't drift apart; it never
// shows an Advanced Setting.
import { LLM_PROVIDER_CHOICES, SETTING_FIELDS, settingsFieldsFor, type SettingFieldMeta, type SettingsDraft } from "./settingsForm";

/** The wizard's LLM Provider select. It leaves out providers that sign in to an account
 * (OpenAI Codex): the wizard has no Sign in with ChatGPT step yet (#242), so they are
 * chosen in Settings, where the sign-in is. */
export const WIZARD_PROVIDER_FIELD: SettingFieldMeta = {
  ...SETTING_FIELDS.LLM_PROVIDER,
  choices: LLM_PROVIDER_CHOICES.filter((c) => !c.signIn),
};

/** The marker that records the Setup Wizard was finished or skipped. */
export const SETUP_MARKER = "setup.completedAt";

export type WizardStep = "welcome" | "provider" | "connection" | "finnhub" | "done";

/** What decides which steps are walked: the chosen Active Provider, and whether the user
 * chose "Skip AI for now". */
export type WizardPath = { provider: string; aiSkipped: boolean };

/** The wizard shows only once the markers have loaded and setup.completedAt (as useMarker
 * reports it) is absent. A
 * failed or pending load shows nothing, so the wizard never flashes over a set-up app. */
export function shouldShowSetupWizard(completedAt: string | null | undefined): boolean {
  return completedAt === null;
}

/** The steps, in order. The connection step is left out when there's no provider to
 * connect: AI was skipped, or "None (AI off)" was chosen. */
export function wizardSteps({ provider, aiSkipped }: WizardPath): WizardStep[] {
  const connection: WizardStep[] = aiSkipped || provider === "none" ? [] : ["connection"];
  return ["welcome", "provider", ...connection, "finnhub", "done"];
}

/** The step after `step` (the last one stays put). */
export function nextStep(step: WizardStep, path: WizardPath): WizardStep {
  const steps = wizardSteps(path);
  return steps[Math.min(steps.indexOf(step) + 1, steps.length - 1)];
}

/** The step before `step` (the first one stays put). */
export function previousStep(step: WizardStep, path: WizardPath): WizardStep {
  const steps = wizardSteps(path);
  return steps[Math.max(steps.indexOf(step) - 1, 0)];
}

const NOT_ON_CONNECTION_STEP = new Set(["LLM_PROVIDER", "FINNHUB_API_KEY"]);

/** The Settings a step asks for, in order, when `provider` is the chosen Active Provider. */
export function stepFields(step: WizardStep, provider: string): string[] {
  switch (step) {
    case "provider":
      return ["LLM_PROVIDER"];
    case "connection":
      return provider === "none"
        ? []
        : settingsFieldsFor(provider).filter((name) => !NOT_ON_CONNECTION_STEP.has(name));
    case "finnhub":
      return ["FINNHUB_API_KEY"];
    default:
      return [];
  }
}

/** Every Setting the AI steps can edit, for any provider. */
const AI_FIELDS = new Set(
  LLM_PROVIDER_CHOICES.map((c) => c.id).flatMap((p) => [
    ...stepFields("provider", p),
    ...stepFields("connection", p),
  ])
);

/** The draft after "Skip AI for now": every unsaved AI edit is dropped, so AI is left as it
 * is (unconfigured on a fresh install, and untouched when env vars already set it up). */
export function skipAiDraft(draft: SettingsDraft): SettingsDraft {
  return Object.fromEntries(Object.entries(draft).filter(([name]) => !AI_FIELDS.has(name)));
}
