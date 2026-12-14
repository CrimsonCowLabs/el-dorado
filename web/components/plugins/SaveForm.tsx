"use client";

import type { ReactNode } from "react";

type Props = {
  /** Labels the form, for the item it saves. */
  label: string;
  children: ReactNode;
  /** Something in this item differs from what's saved. */
  dirty: boolean;
  saving: boolean;
  /** This item's last save succeeded. */
  saveSucceeded: boolean;
  saveError: Error | null;
  onSave: () => void;
  /** The status line's hint while nothing else shows; by default, the Settings modal's. */
  hint?: string;
};

const DEFAULT_HINT = "Changes apply to the next request. Settings set by environment can only be changed there.";

/**
 * One item's fields on the Plugins page (eodgooch/OpenTerminal#252) with its own Save: a Plugin's Settings, the
 * License Key, or the order of Market Data Sources. Below them, one line of status, the way the
 * Settings modal's footer shows it: a failed save's error, else "✓ Settings saved" (eodgooch/OpenTerminal#244) until
 * the next edit, else the hint.
 */
export default function SaveForm({ label, children, dirty, saving, saveSucceeded, saveError, onSave, hint = DEFAULT_HINT }: Props) {
  const saved = saveSucceeded && !dirty;
  return (
    <form
      aria-label={label}
      className="flex flex-col gap-3"
      onSubmit={(e) => {
        e.preventDefault();
        if (dirty && !saving) onSave();
      }}
    >
      {children}
      <div className="flex items-center gap-2 pt-2 border-t border-[var(--border)]">
        <span className="flex-1 dim">
          {saveError ? (
            <span className="down">{saveError.message}</span>
          ) : saved ? (
            <span className="up" role="status">
              ✓ Settings saved
            </span>
          ) : (
            hint
          )}
        </span>
        <button type="submit" className="term-btn amber" disabled={!dirty || saving}>
          {saving ? "Saving…" : "Save"}
        </button>
      </div>
    </form>
  );
}
