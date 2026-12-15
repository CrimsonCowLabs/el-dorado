"use client";

import SettingField from "./SettingField";
import { brokersSettings, type SettingsDraft, type SettingView } from "../../lib/settingsForm";

type Props = {
  settings: SettingView[];
  draft: SettingsDraft;
  onChange: (name: string, value: string | null | undefined) => void;
};

/**
 * Settings › Brokers (ADR-0021, #64), in the Personal group: the User's own Trading Switch, which
 * every User has and which used to sit in Settings › Advanced. One set by environment shows as
 * "set by environment" and can't be edited, and a saved change applies to the next order.
 */
export default function BrokersSettings({ settings, draft, onChange }: Props) {
  const fields = brokersSettings(settings);
  if (fields.length === 0) return null;
  return (
    <section className="flex flex-col gap-3">
      <h3 className="panel-title">Brokers</h3>
      {fields.map((s) => (
        <SettingField key={s.name} setting={s} draft={draft[s.name]} onChange={(v) => onChange(s.name, v)} />
      ))}
    </section>
  );
}
