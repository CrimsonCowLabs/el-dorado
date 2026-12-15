"use client";

import type { ReactNode } from "react";
import SettingField from "./SettingField";
import { chosenProvider, settingsFieldsFor, signsIn, type SettingsDraft, type SettingView } from "../../lib/settingsForm";

type Props = {
  settings: SettingView[];
  draft: SettingsDraft;
  onChange: (name: string, value: string | null | undefined) => void;
  /** Shown under the AI assistant fields: Settings › AI passes <TestConnection />. */
  connectionTest?: ReactNode;
  /** Shown in place of a key field when the chosen provider signs in to an account
   * (OpenAI Codex, ADR-0014): Settings › AI passes <ChatGptSignIn />. */
  providerSignIn?: ReactNode;
  /** Only one of its two parts, as the Settings page's AI and Market data sections show them
   * (#51); both when omitted. */
  part?: "ai" | "market-data";
};

const MARKET_DATA_FIELDS = new Set(["FINNHUB_API_KEY"]);

/**
 * The main Settings (ADR-0010's setup tier): the Active Provider, that provider's key or base URL
 * (or, for OpenAI Codex, its Sign in with ChatGPT panel), the model, and the Finnhub key. Which
 * fields show follows the provider chosen in the draft, before it's saved. It never shows
 * Advanced Settings, which have their own section (AdvancedSettings). On the Settings page (#51)
 * its AI part is Settings › AI and its market data part Settings › Market data.
 */
export default function SettingsForm({ settings, draft, onChange, connectionTest, providerSignIn, part }: Props) {
  const byName = new Map(settings.map((s) => [s.name, s]));
  const provider = chosenProvider(settings, draft);
  const fields = settingsFieldsFor(provider)
    .map((name) => byName.get(name))
    .filter((s): s is SettingView => s !== undefined);
  const aiFields = fields.filter((s) => !MARKET_DATA_FIELDS.has(s.name));

  const renderField = (s: SettingView) => (
    <SettingField key={s.name} setting={s} draft={draft[s.name]} onChange={(v) => onChange(s.name, v)} />
  );

  return (
    <div className="flex flex-col gap-4">
      {part !== "market-data" && (
        <section className="flex flex-col gap-3">
          <h3 className="panel-title">AI assistant</h3>
          {aiFields.filter((s) => s.name === "LLM_PROVIDER").map(renderField)}
          {signsIn(provider) && providerSignIn}
          {aiFields.filter((s) => s.name !== "LLM_PROVIDER").map(renderField)}
          {connectionTest}
        </section>
      )}
      {part !== "ai" && (
        <section className="flex flex-col gap-3">
          <h3 className="panel-title">Market data</h3>
          {fields.filter((s) => MARKET_DATA_FIELDS.has(s.name)).map(renderField)}
        </section>
      )}
    </div>
  );
}
