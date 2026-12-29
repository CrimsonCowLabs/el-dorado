// Each Settings item's panel saves on its own (#81, #85), kept free of React like settingsForm.ts:
// which Settings an item's panel shows, what its one Save sends (only that item's changes, with
// PUT /api/settings), and the one status line under its Save. It replaces the shared draft of
// the Settings page's sections and their footer (#51).

import { connectionSaveWarning, type ConnectionTestResult } from "./connectionTest";
import type { SettingsItemId } from "./settingsBoard";
import {
  AI_ADVANCED_FIELDS,
  ALERT_DELIVERY_FIELDS,
  BROKERS_FIELDS,
  buildSettingsUpdate,
  chosenProvider,
  LICENSE_KEY_SETTING,
  settingsFieldsFor,
  type SettingsDraft,
  type SettingsUpdate,
  type SettingView,
} from "./settingsForm";

/** The Settings of each item that saves a draft with PUT /api/settings, by item id, in the order
 * its panel shows them. The LLM Provider's follow the provider chosen (see settingsItemSettings). */
const ITEM_SETTINGS: Record<string, (settings: SettingView[], draft: SettingsDraft) => string[]> = {
  "llm-provider": (settings, draft) =>
    settingsFieldsFor(chosenProvider(settings, draft)).filter((name) => name !== "FINNHUB_API_KEY"),
  "llm-advanced": () => AI_ADVANCED_FIELDS,
  "trading-switch": () => BROKERS_FIELDS,
  "alert-delivery": () => ALERT_DELIVERY_FIELDS,
  finnhub: () => ["FINNHUB_API_KEY"],
  "license-key": () => [LICENSE_KEY_SETTING],
  "shared-ai": () => ["SHARED_AI"],
  bargo: () => ["BARGO_API_KEY"],
};

/** Whether an item's panel keeps a draft of Settings that its Save sends with PUT /api/settings.
 * A Broker saves its own per-user Settings elsewhere; the instant items have no Save. */
export function savesDraft(id: SettingsItemId): boolean {
  return id in ITEM_SETTINGS;
}

/** The Settings an item's panel shows, in order, those the server reports (one set by
 * environment included, to show it disabled). None for an item that saves no draft. */
export function settingsItemSettings(id: SettingsItemId, settings: SettingView[], draft: SettingsDraft): SettingView[] {
  const names = ITEM_SETTINGS[id]?.(settings, draft) ?? [];
  return names.flatMap((name) => settings.filter((s) => s.name === name));
}

/** What the item's Save sends: only its own Settings shown that differ from what's stored, so
 * another item's unsaved edits are never sent. Empty while nothing differs. */
export function settingsItemUpdate(id: SettingsItemId, settings: SettingView[], draft: SettingsDraft): SettingsUpdate {
  const own = new Set(settingsItemSettings(id, settings, draft).map((s) => s.name));
  const update = buildSettingsUpdate(settings, draft);
  return Object.fromEntries(Object.entries(update).filter(([name]) => own.has(name)));
}

/**
 * A panel's draft once a save of `sent` (the draft as it was when Save was pressed) succeeds:
 * the edits it saved are gone, so the panel shows what's stored, but an edit made while it
 * was saving stays, unsaved.
 */
export function draftAfterSave<T>(draft: Record<string, T>, sent: Record<string, T>): Record<string, T> {
  return Object.fromEntries(Object.entries(draft).filter(([name, value]) => !(name in sent) || sent[name] !== value));
}

export type PanelStatus = { kind: "error" | "saved" | "warning" | "ok" | "hint"; text: string };

export const PANEL_HINT = "Changes apply to the next request.";

/**
 * The status line under a panel's Save: a failed save's error, else "Saved" (until the next
 * edit, which resets it), else a failed Test connection's warning (which never disables Save),
 * else a Test connection that worked, else the hint.
 */
export function panelStatus({
  saveError,
  saved,
  test,
  channelTest = null,
  hint = PANEL_HINT,
}: {
  saveError: Error | null;
  saved: boolean;
  test: ConnectionTestResult | null;
  /** An alert delivery channel's test message (#165): sent, or why not. */
  channelTest?: { ok: boolean; message: string } | null;
  hint?: string;
}): PanelStatus {
  if (saveError) return { kind: "error", text: saveError.message };
  if (saved) return { kind: "saved", text: "Saved" };
  if (channelTest) return { kind: channelTest.ok ? "ok" : "warning", text: channelTest.message };
  const warning = connectionSaveWarning(test);
  if (test && !test.ok && warning) return { kind: "warning", text: `${test.message} ${warning}` };
  if (test?.ok) return { kind: "ok", text: test.message };
  return { kind: "hint", text: hint };
}

/** The Settings each alert delivery channel's test message is sent with (#165). */
export const CHANNEL_TEST_SETTINGS = {
  ntfy: ["NTFY_TOPIC_URL", "NTFY_ACCESS_TOKEN"],
  telegram: ["TELEGRAM_BOT_TOKEN", "TELEGRAM_CHAT_ID"],
} as const;

/**
 * What a channel's test sends: each of its Settings edited in the draft, so an unsaved value is
 * what's tested. A Setting left out is the saved one, which is how a saved token is tested
 * without the browser ever holding it; null means none (cleared). A secret's empty draft is no
 * edit, as in a save.
 */
export function channelTestValues(
  channel: keyof typeof CHANNEL_TEST_SETTINGS,
  settings: SettingView[],
  draft: SettingsDraft
): Record<string, string | null> {
  const values: Record<string, string | null> = {};
  for (const name of CHANNEL_TEST_SETTINGS[channel]) {
    const setting = settings.find((s) => s.name === name);
    const edit = draft[name];
    if (!setting || !setting.editable || edit === undefined) continue;
    if (setting.secret && edit !== null && edit.trim() === "") continue;
    values[name] = edit === null ? null : edit.trim() || null;
  }
  return values;
}
