"use client";

import type { ReactNode } from "react";
import FieldHelp from "./FieldHelp";
import { hasFieldHelp, helpPopoverId } from "../../lib/helpPopover";
import { describeSetting, SETTING_FIELDS, type SettingFieldMeta, type SettingView } from "../../lib/settingsForm";

type Props = {
  setting: SettingView;
  /** The unsaved edit, if any (see SettingsDraft). */
  draft: string | null | undefined;
  onChange: (value: string | null | undefined) => void;
  /** How to show it, for a field not in SETTING_FIELDS (a Plugin Setting, eodgooch/OpenTerminal#177). */
  meta?: SettingFieldMeta;
  /** Show its hint behind an ⓘ beside the label instead of as dim text under the field, as the
   * Plugins page does (eodgooch/OpenTerminal#253). */
  helpPopover?: boolean;
  /** Shown right after the label, such as a Plugin Setting's "required" tag (#40). */
  labelTag?: ReactNode;
  /** The board world's look (a Settings item's panel, #85): an `so-field` label, steel-bordered
   * Clear and Undo. The terminal look (globals.css) when omitted. */
  look?: FieldLook;
};

export type FieldLook = "terminal" | "board";

/** The classes each look draws a field with; a Plugin's checkbox Setting (PluginPane) uses them too. */
export const FIELD_LOOKS = {
  terminal: {
    field: "flex flex-col gap-1",
    head: "flex justify-between",
    label: "amber",
    control: "w-full px-2 py-1",
    secret: "flex-1 px-2 py-1",
    secretRow: "flex gap-2 items-center",
    button: "term-btn",
    muted: "dim",
    check: "amber",
  },
  board: {
    field: "settings-field",
    head: "settings-field-head",
    label: "so-field",
    control: "settings-field-control",
    secret: "settings-field-control",
    secretRow: "settings-field-secret",
    button: "so-btn",
    muted: "settings-field-note",
    check: "so-field settings-field-check",
  },
} as const;

/**
 * One Setting's field: its label, where its value comes from, and the control. A Setting
 * set by environment is shown but disabled. A secret's input never holds the stored value
 * (the server never sends it): typing replaces it, and Clear removes the stored one.
 * Used by the main section, the Advanced section, and the Setup Wizard (eodgooch/OpenTerminal#174). A field
 * with `choices` in SETTING_FIELDS is a select. The Plugins page draws a Plugin's own text,
 * select and secret Settings with it too, passing their `meta`, with `helpPopover`.
 */
export default function SettingField({
  setting,
  draft,
  onChange,
  meta: givenMeta,
  helpPopover = false,
  labelTag,
  look = "terminal",
}: Props) {
  const cls = FIELD_LOOKS[look];
  const meta = givenMeta ?? SETTING_FIELDS[setting.name] ?? { label: setting.name };
  const id = `setting-${setting.name}`;
  const locked = !setting.editable;
  const popover = helpPopover && hasFieldHelp(meta.hint, meta.helpUrl);
  const describedBy = popover ? helpPopoverId(id) : undefined;

  let controlEl: ReactNode;
  if (meta.choices && !setting.secret) {
    const current = draft ?? setting.value ?? "";
    const known = meta.choices.some((c) => c.id === current);
    controlEl = (
      <select id={id} aria-describedby={describedBy} className={cls.control} value={current} disabled={locked} onChange={(e) => onChange(e.target.value)}>
        {meta.choices.map((c) => (
          <option key={c.id} value={c.id}>
            {c.label}
          </option>
        ))}
        {!known && <option value={current}>{current}</option>}
      </select>
    );
  } else if (setting.secret) {
    const clearing = draft === null;
    controlEl = (
      <div className={cls.secretRow}>
        <input
          id={id}
          aria-describedby={describedBy}
          type="password"
          autoComplete="off"
          className={cls.secret}
          value={typeof draft === "string" ? draft : ""}
          placeholder={locked ? "" : setting.set ? "Enter a new key to replace it" : meta.placeholder ?? "Paste the key"}
          disabled={locked || clearing}
          onChange={(e) => onChange(e.target.value)}
        />
        {!locked && setting.source === "stored" && !clearing && (
          <button type="button" className={cls.button} onClick={() => onChange(null)}>
            Clear
          </button>
        )}
        {clearing && (
          <button type="button" className={cls.button} onClick={() => onChange(undefined)}>
            Undo
          </button>
        )}
      </div>
    );
  } else {
    controlEl = (
      <input
        id={id}
        aria-describedby={describedBy}
        type="text"
        className={cls.control}
        value={draft ?? setting.value ?? ""}
        placeholder={meta.placeholder}
        disabled={locked}
        onChange={(e) => onChange(e.target.value)}
      />
    );
  }

  return (
    <div className={cls.field} data-locked={look === "board" && locked ? "" : undefined}>
      <div className={`${cls.head}${popover ? " relative" : ""}`}>
        <span className="flex items-center gap-1">
          <label htmlFor={id} className={cls.label}>
            {meta.label}
          </label>
          {labelTag}
          {popover && <FieldHelp controlId={id} label={meta.label} description={meta.hint ?? ""} helpUrl={meta.helpUrl} />}
        </span>
        <span className={cls.muted}>
          {draft === null && setting.secret ? "will be cleared when you save" : describeSetting(setting)}
        </span>
      </div>
      {controlEl}
      {meta.hint && !helpPopover && <span className={cls.muted}>{meta.hint}</span>}
    </div>
  );
}
