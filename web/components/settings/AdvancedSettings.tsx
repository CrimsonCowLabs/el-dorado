"use client";

import SettingField from "./SettingField";
import { advancedSettings, type SettingsDraft, type SettingView } from "../../lib/settingsForm";

type Props = {
  settings: SettingView[];
  draft: SettingsDraft;
  onChange: (name: string, value: string | null | undefined) => void;
};

/**
 * Settings › Advanced (ADR-0010's second tier, eodgooch/OpenTerminal#173): the Fallback Provider, Ollama's model
 * and Vision Model, Groq's Vision Model, Anthropic's base URL and the Bargo API key (eodgooch/OpenTerminal#185).
 * Its own section of the Settings page (#51), and never part of the Setup Wizard. Its fields
 * follow the same rules as the main section: one set by environment shows as "set by
 * environment" and can't be edited, and a saved change applies to the next request.
 */
export default function AdvancedSettings({ settings, draft, onChange }: Props) {
  const fields = advancedSettings(settings);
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
