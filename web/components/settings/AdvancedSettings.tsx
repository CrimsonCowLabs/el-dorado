"use client";

import SettingField from "./SettingField";
import { advancedSettings, aiAdvancedSettings, type SettingsDraft, type SettingView } from "../../lib/settingsForm";

type Props = {
  settings: SettingView[];
  draft: SettingsDraft;
  onChange: (name: string, value: string | null | undefined) => void;
  /** Whose advanced Settings: the server's, in Settings › Advanced (the default), or the User's
   * own LLM Provider's, under Settings › AI (#69). */
  part?: "server" | "ai";
};

/**
 * Advanced Settings (ADR-0010's second tier, eodgooch/OpenTerminal#173), never part of the Setup
 * Wizard. The server's are Settings › Advanced, its own section of the Settings page (#51): the
 * Shared AI switch (#69) and the Bargo API key (eodgooch/OpenTerminal#185). The User's own LLM
 * Provider's (the Fallback Provider, Ollama's model and Vision Model, Groq's Vision Model and
 * Anthropic's base URL) are under Settings › AI, since each User has their own (#69). Their fields
 * follow the same rules as the main section: one set by environment shows as "set by environment"
 * and can't be edited, and a saved change applies to the next request.
 */
export default function AdvancedSettings({ settings, draft, onChange, part = "server" }: Props) {
  const fields = part === "ai" ? aiAdvancedSettings(settings) : advancedSettings(settings);
  if (fields.length === 0) return null;
  return (
    <section className="flex flex-col gap-3">
      <h3 className="panel-title">Advanced</h3>
      {fields.map((s) => (
        <SettingField key={s.name} setting={s} draft={draft[s.name]} onChange={(v) => onChange(s.name, v)} />
      ))}
    </section>
  );
}
