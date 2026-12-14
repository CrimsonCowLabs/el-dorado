"use client";

type Props = {
  /** The last save succeeded. Reopening Settings resets it. */
  saveSucceeded: boolean;
  saveError: Error | null;
  /** Why the last Test connection failed, while its values are still the ones in the form. */
  testWarning: string | null;
  /** Something in the modal differs from what's saved. */
  dirty: boolean;
  saving: boolean;
  onClose: () => void;
};

/**
 * The Settings modal's footer: one line of status, then Cancel and Save. The status is a failed
 * save's error, else the confirmation of a successful one ("✓ Settings saved", eodgooch/OpenTerminal#244), else a
 * failed Test connection's warning, else the hint. The confirmation lasts while nothing differs
 * from what was saved, so the next edit clears it. While it shows, Cancel reads Close, since there
 * is nothing left to cancel. A failed test warns but never disables Save.
 */
export default function SettingsFooter({ saveSucceeded, saveError, testWarning, dirty, saving, onClose }: Props) {
  const saved = saveSucceeded && !dirty;
  return (
    <div className="flex items-center gap-2 px-3 py-2 border-t border-[var(--border)]">
      <span className="flex-1 dim">
        {saveError ? (
          <span className="down">{saveError.message}</span>
        ) : saved ? (
          <span className="up" role="status">
            ✓ Settings saved
          </span>
        ) : testWarning ? (
          <span className="amber" role="alert">
            ⚠ {testWarning}
          </span>
        ) : (
          "Changes apply to the next request. Settings set by environment can only be changed there."
        )}
      </span>
      <button type="button" className="term-btn" onClick={onClose}>
        {saved ? "Close" : "Cancel"}
      </button>
      <button type="submit" className="term-btn amber" disabled={!dirty || saving}>
        {saving ? "Saving…" : "Save"}
      </button>
    </div>
  );
}
