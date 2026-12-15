// The Settings page (#51, ADR-0018), at /settings: its sections, in the left nav's order, and
// which one a URL shows, kept free of React like pluginsPage.ts. It replaced the Settings modal;
// each of the modal's parts is a section at /settings/<section>, and the Plugins page is the
// Plugins section at the URLs it already had (/settings/plugins/[id]).
//
// The sections fall in two groups (ADR-0021, #64): Personal, every User's own, and Server, the
// server's settings, which only an Admin sees or changes.

import { PLUGINS_PAGE_PATH } from "./pluginsPage";

export const SETTINGS_PATH = "/settings";

export type SettingsSectionId = "ai" | "profile" | "brokers" | "market-data" | "plugins" | "users" | "advanced";

export type SettingsGroupId = "personal" | "server";

export type SettingsSection = { id: SettingsSectionId; label: string; group: SettingsGroupId };

export const SETTINGS_GROUPS: Array<{ id: SettingsGroupId; label: string }> = [
  { id: "personal", label: "Personal" },
  { id: "server", label: "Server" },
];

export const SETTINGS_SECTIONS: SettingsSection[] = [
  { id: "ai", label: "AI", group: "personal" },
  { id: "profile", label: "Profile", group: "personal" },
  { id: "brokers", label: "Brokers", group: "personal" },
  { id: "market-data", label: "Market data", group: "server" },
  { id: "plugins", label: "Plugins", group: "server" },
  // Settings › Users (ADR-0021, #67): an Admin manages the server's Users.
  { id: "users", label: "Users", group: "server" },
  { id: "advanced", label: "Advanced", group: "server" },
];

/** The section /settings itself shows. */
export const FIRST_SETTINGS_SECTION: SettingsSectionId = "ai";

/** Whether a section holds the server's settings, which only an Admin sees. */
export function isServerSection(id: SettingsSectionId): boolean {
  return SETTINGS_SECTIONS.some((s) => s.id === id && s.group === "server");
}

/** The nav's groups, each with its sections in order: both for an Admin, and only Personal for
 * anyone else, or while it isn't known yet whether the User is an Admin. */
export function settingsNav(admin: boolean | undefined): Array<{ id: SettingsGroupId; label: string; sections: SettingsSection[] }> {
  return SETTINGS_GROUPS.filter((g) => g.id === "personal" || admin === true).map((g) => ({
    ...g,
    sections: SETTINGS_SECTIONS.filter((s) => s.group === g.id),
  }));
}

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
