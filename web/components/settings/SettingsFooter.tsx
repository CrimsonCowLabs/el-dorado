"use client";

type Props = {
  /** The last save succeeded. Opening another section resets it. */
  saveSucceeded: boolean;
  saveError: Error | null;
  /** Why the last Test connection failed, while its values are still the ones in the form. */
  testWarning: string | null;
  /** Something in the section differs from what's saved. */
  dirty: boolean;
  saving: boolean;
  /** Drops the unsaved edits, so the section shows what's saved again. */
  onDiscard: () => void;
};

/**
 * The footer of a Settings page section that saves a draft (#51): one line of status, then
 * Discard and Save, at the bottom of the page. The status is a failed save's error, else the
 * confirmation of a successful one ("✓ Settings saved", eodgooch/OpenTerminal#244), else a failed
 * Test connection's warning, else the hint. The confirmation lasts while nothing differs from what
 * was saved, so the next edit clears it. Discard and Save are disabled while nothing differs. A
 * failed test warns but never disables Save.
 */
export default function SettingsFooter({ saveSucceeded, saveError, testWarning, dirty, saving, onDiscard }: Props) {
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
      <button type="button" className="term-btn" onClick={onDiscard} disabled={!dirty || saving}>
        Discard
      </button>
      <button type="submit" className="term-btn amber" disabled={!dirty || saving}>
        {saving ? "Saving…" : "Save"}
      </button>
    </div>
  );
}
