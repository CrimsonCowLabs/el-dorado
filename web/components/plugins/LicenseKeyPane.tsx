"use client";

import SaveForm from "./SaveForm";
import SettingField from "../settings/SettingField";
import type { SettingView } from "../../lib/settingsForm";

type Props = {
  licenseKey: SettingView;
  draft: string | null | undefined;
  onChange: (value: string | null | undefined) => void;
  dirty: boolean;
  saving: boolean;
  saveSucceeded: boolean;
  saveError: Error | null;
  onSave: () => void;
};

/**
 * The License Key on the Plugins page (ADR-0010, eodgooch/OpenTerminal#179, eodgooch/OpenTerminal#252): one write-only key for the whole
 * account, never one per Plugin; the hosted API decides what it unlocks. It is a core Setting,
 * saved with its own Save through PUT /api/settings. What it is sits behind the ⓘ beside it (eodgooch/OpenTerminal#253).
 */
export default function LicenseKeyPane({ licenseKey, draft, onChange, ...save }: Props) {
  return (
    <SaveForm label="License Key" {...save}>
      <SettingField setting={licenseKey} draft={draft} onChange={onChange} helpPopover />
    </SaveForm>
  );
}
