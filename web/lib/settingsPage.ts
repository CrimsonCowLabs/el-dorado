// The Settings page (#51, ADR-0018), at /settings: its path, its two groups, and the URLs of
// today's sections, which links elsewhere in the app still use. Since #84 the page is one board
// of items (settingsBoard.ts), and each section's URL opens its first item.
//
// The page's rows fall in two groups (ADR-0021, #64): Personal, every User's own, and Server, the
// server's settings, which only an Admin sees or changes.

import { PLUGINS_PAGE_PATH } from "./pluginsPage";

// The path and the two groups are the settings catalogue's (#219), which the server reads too.
export { SETTINGS_GROUPS, SETTINGS_PATH, type SettingsGroupId } from "@crimsoncowlabs/el-dorado-settings-catalogue";
import { SETTINGS_PATH } from "@crimsoncowlabs/el-dorado-settings-catalogue";

export type SettingsSectionId = "ai" | "profile" | "brokers" | "market-data" | "plugins" | "users" | "advanced";

/** The Settings page, or one of today's sections, which opens its first item (settingsItemOf). */
export function settingsHref(section?: SettingsSectionId): string {
  if (!section) return SETTINGS_PATH;
  return section === "plugins" ? PLUGINS_PAGE_PATH : `${SETTINGS_PATH}/${section}`;
}
