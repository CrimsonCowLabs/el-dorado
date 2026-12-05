"use client";

import type { ReactNode } from "react";
import SettingField from "./SettingField";
import { chosenProvider, settingsFieldsFor, type SettingsDraft, type SettingView } from "../../lib/settingsForm";

type Props = {
  settings: SettingView[];
  draft: SettingsDraft;
  onChange: (name: string, value: string | null | undefined) => void;
  /** Shown under the AI assistant fields: the modal passes <TestConnection />. */
  connectionTest?: ReactNode;
};

const MARKET_DATA_FIELDS = new Set(["FINNHUB_API_KEY"]);

/**
 * The Settings modal's main section (ADR-0010's setup tier): the Active Provider, that
 * provider's key or base URL, the model, and the Finnhub key. Which fields show follows the
 * provider chosen in the draft, before it's saved. It never shows Advanced Settings, which
 * have their own section (AdvancedSettings) beside it in SettingsModal, as Plugins (#176) will.
 */
export default function SettingsForm({ settings, draft, onChange, connectionTest }: Props) {
  const byName = new Map(settings.map((s) => [s.name, s]));
  const fields = settingsFieldsFor(chosenProvider(settings, draft))
    .map((name) => byName.get(name))
    .filter((s): s is SettingView => s !== undefined);

  const renderField = (s: SettingView) => (
    <SettingField key={s.name} setting={s} draft={draft[s.name]} onChange={(v) => onChange(s.name, v)} />
  );

  return (
    <div className="flex flex-col gap-4">
      <section className="flex flex-col gap-3">
        <h3 className="panel-title">AI assistant</h3>
        {fields.filter((s) => !MARKET_DATA_FIELDS.has(s.name)).map(renderField)}
        {connectionTest}
      </section>
      <section className="flex flex-col gap-3">
        <h3 className="panel-title">Market data</h3>
        {fields.filter((s) => MARKET_DATA_FIELDS.has(s.name)).map(renderField)}
      </section>
    </div>
  );
}
