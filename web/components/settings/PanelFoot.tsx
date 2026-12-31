"use client";

import { APP_LABELS } from "@crimsoncowlabs/el-dorado-settings-catalogue/help";
import type { ReactNode } from "react";
import type { PanelStatus } from "../../lib/settingsItemPanel";

type Props = {
  /** The status line's text, from panelStatus. */
  status: PanelStatus;
  /** Something in the panel differs from what's saved. */
  dirty: boolean;
  saving: boolean;
  /** Something differs but can't be saved as it is (an Accounts Cash Balance that isn't a
   * number, #98): Save is disabled, Discard isn't. */
  invalid?: boolean;
  /** Drops the panel's unsaved edits, so it shows what's saved again. */
  onDiscard: () => void;
  /** Secondary actions, such as Test connection or a Broker's Check: steel-bordered buttons. */
  actions?: ReactNode;
};

/**
 * The foot of a Settings item's panel (#85): Save, the panel's one amber button (DESIGN.md's One
 * Amber Face rule), a submit button of the panel's form; Discard and any secondary actions as
 * steel-bordered buttons; and under them one status line (see panelStatus). Save and Discard are
 * disabled while nothing differs from what's saved, and Save while it saves. It replaces the
 * Settings page's footer (#51).
 */
export default function PanelFoot({ status, dirty, saving, invalid = false, onDiscard, actions }: Props) {
  return (
    <div className="so-panel-foot settings-panel-foot">
      <div className="settings-panel-actions">
        <button type="submit" className="so-btn so-btn-primary" disabled={!dirty || saving || invalid}>
          {saving ? "Saving…" : APP_LABELS.SAVE}
        </button>
        <button type="button" className="so-btn" onClick={onDiscard} disabled={!dirty || saving}>
          Discard
        </button>
        {actions}
      </div>
      <StatusLine status={status} />
    </div>
  );
}

/** What an instant item's action did, or why it was refused. */
export type ActionResult = { ok: boolean; message: string } | null;

/** An instant item's action's result (#86) as the status line under Save shows one: what it did
 * with a ✓, or why it was refused as `so-error`. Nothing before any action. */
export function ResultLine({ result }: { result: ActionResult }): ReactNode {
  if (!result) return null;
  return <StatusLine status={{ kind: result.ok ? "ok" : "error", text: result.message }} />;
}

function StatusLine({ status }: { status: PanelStatus }): ReactNode {
  switch (status.kind) {
    case "error":
      return (
        <p className="so-error" role="alert">
          {status.text}
        </p>
      );
    case "saved":
    case "ok":
      return (
        <p className="settings-status" data-status={status.kind} role="status">
          ✓ {status.text}
        </p>
      );
    case "warning":
      // A refusal, drawn as the world draws one (so-error, led by its red lamp), never a glyph
      return (
        <p className="so-error" data-status="warning" role="alert">
          {status.text}
        </p>
      );
    default:
      return (
        <p className="settings-status" data-status="hint">
          {status.text}
        </p>
      );
  }
}
