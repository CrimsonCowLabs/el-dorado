// The Setup Wizard's step logic (ADR-0010, "The Setup Wizard and how a first run is
// detected", eodgooch/OpenTerminal#174), kept free of React. Its fields come from settingsFieldsFor, the same
// list the Settings page's AI and Market data sections show, so the two can't drift apart; it never
// shows an Advanced Setting. Its LLM Provider choices are Settings' own, OpenAI Codex included:
// for a provider that signs in, the connection step shows the Settings sign-in panel where the
// key field would be (eodgooch/OpenTerminal#242).
import type { PluginView } from "./pluginSettings";
import { LLM_PROVIDER_CHOICES, settingsFieldsFor, type SettingsDraft } from "./settingsForm";

/** The marker that records the Setup Wizard was finished or skipped. */
export const SETUP_MARKER = "setup.completedAt";

export type WizardStep = "welcome" | "provider" | "connection" | "finnhub" | "done";

/** What decides which steps are walked: the chosen Active Provider, whether the user chose
 * "Skip AI for now", and whether they are an Admin (true unless said otherwise). */
export type WizardPath = { provider: string; aiSkipped: boolean; admin?: boolean };

/** The wizard shows only once the markers have loaded and setup.completedAt (as useMarker
 * reports it) is absent. A
 * failed or pending load shows nothing, so the wizard never flashes over a set-up app. */
export function shouldShowSetupWizard(completedAt: string | null | undefined): boolean {
  return completedAt === null;
}

/** The steps, in order. The connection step is left out when there's no provider to
 * connect: AI was skipped, or "None (AI off)" was chosen. The LLM Provider steps set up the
 * User's own (ADR-0021, #69), so every User walks them; the Finnhub step sets up the server's
 * market data, so a User who isn't an Admin skips it (#64). */
export function wizardSteps({ provider, aiSkipped, admin = true }: WizardPath): WizardStep[] {
  const connection: WizardStep[] = aiSkipped || provider === "none" ? [] : ["connection"];
  const marketData: WizardStep[] = admin ? ["finnhub"] : [];
  return ["welcome", "provider", ...connection, ...marketData, "done"];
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

/** What the last step's line about the Plugins command names (eodgooch/OpenTerminal#255): installed Plugins by id,
 * hyphens read as spaces ("paper-broker" is "paper broker"), and whether they are switched off. */
export type PluginsNote = {
  names: string;
  /** True when the names are the switched-off Plugins; false when every Plugin is already on. */
  namesOff: boolean;
};

/** What the line needs to know about each installed Plugin. */
export type InstalledPlugin = Pick<PluginView, "id" | "enabled">;

/** The last step's line about the Plugins command, or null when no Plugin is installed (or the
 * list hasn't loaded). It names the switched-off Plugins, or every Plugin when all are already
 * on. The wizard only points to the command: it gains no Plugin steps (ADR-0010). */
export function pluginsNote(plugins: readonly InstalledPlugin[] | undefined): PluginsNote | null {
  if (!plugins || plugins.length === 0) return null;
  const off = plugins.filter((p) => !p.enabled);
  const named = off.length > 0 ? off : plugins;
  return { names: listOf(named.map((p) => p.id.replace(/-/g, " "))), namesOff: off.length > 0 };
}

/** "a", "a and b", "a, b and c". */
function listOf(items: string[]): string {
  if (items.length <= 1) return items[0] ?? "";
  return `${items.slice(0, -1).join(", ")} and ${items[items.length - 1]}`;
}
