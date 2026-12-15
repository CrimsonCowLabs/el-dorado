// The Settings page (#51, ADR-0018), at /settings: its sections, in the left nav's order, and
// which one a URL shows, kept free of React like pluginsPage.ts. It replaced the Settings modal;
// each of the modal's parts is a section at /settings/<section>, and the Plugins page is the
// Plugins section at the URLs it already had (/settings/plugins/[id]).

import { PLUGINS_PAGE_PATH } from "./pluginsPage";

export const SETTINGS_PATH = "/settings";

export type SettingsSectionId = "ai" | "market-data" | "advanced" | "profile" | "plugins";

export type SettingsSection = { id: SettingsSectionId; label: string };

export const SETTINGS_SECTIONS: SettingsSection[] = [
  { id: "ai", label: "AI" },
  { id: "market-data", label: "Market data" },
  { id: "advanced", label: "Advanced" },
  { id: "profile", label: "Profile" },
  { id: "plugins", label: "Plugins" },
];

/** The section /settings itself shows. */
export const FIRST_SETTINGS_SECTION: SettingsSectionId = "ai";

/** The Settings page, or one of its sections. */
export function settingsHref(section?: SettingsSectionId): string {
  if (!section) return SETTINGS_PATH;
  return section === "plugins" ? PLUGINS_PAGE_PATH : `${SETTINGS_PATH}/${section}`;
}

/** The section a path shows: /settings shows the first, any Plugins page URL the Plugins
 * section; undefined for a path that is no section of the page. */
export function settingsSectionOf(pathname: string): SettingsSectionId | undefined {
  const path = pathname.replace(/\/+$/, "");
  if (path === SETTINGS_PATH) return FIRST_SETTINGS_SECTION;
  if (!path.startsWith(`${SETTINGS_PATH}/`)) return undefined;
  const first = path.slice(SETTINGS_PATH.length + 1).split("/")[0];
  return SETTINGS_SECTIONS.find((s) => s.id === first)?.id;
}
