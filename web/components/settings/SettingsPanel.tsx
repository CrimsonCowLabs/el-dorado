"use client";

import PluginsPage from "../plugins/PluginsPage";
import { AdvancedSection, AiSection, BrokersSection, MarketDataSection, ProfileSection } from "./SettingsSections";
import UsersSettings from "./UsersSettings";
import { LICENSE_KEY_ITEM, MARKET_DATA_ITEM } from "../../lib/pluginsPage";
import type { SettingsItemId } from "../../lib/settingsBoard";

/** The section components the Settings page had (#51), which hold every item until each gets a
 * panel of its own (#85, #86). */
export type SettingsPanelSection = "ai" | "brokers" | "profile" | "market-data" | "plugins" | "users" | "advanced";

const SECTION_OF: Record<string, SettingsPanelSection> = {
  "llm-provider": "ai",
  "llm-advanced": "ai",
  "trading-switch": "brokers",
  passkeys: "profile",
  password: "profile",
  sessions: "profile",
  "api-tokens": "profile",
  finnhub: "market-data",
  "market-data-order": "plugins",
  "license-key": "plugins",
  "sign-up": "users",
  users: "users",
  "shared-ai": "advanced",
  bargo: "advanced",
};

/**
 * Which section component holds an item, and for the Plugins page's items, which of its items it
 * is (its `itemId`). Undefined for an id that is no item.
 */
export function settingsPanelOf(id: SettingsItemId): { section: SettingsPanelSection; pluginsItem?: string } | undefined {
  if (id.startsWith("brokers/")) return { section: "brokers" };
  if (id.startsWith("plugins/")) return { section: "plugins", pluginsItem: id.slice("plugins/".length) };
  const section = SECTION_OF[id];
  if (!section) return undefined;
  if (id === "market-data-order") return { section, pluginsItem: MARKET_DATA_ITEM };
  if (id === "license-key") return { section, pluginsItem: LICENSE_KEY_ITEM };
  return { section };
}

/**
 * An item's panel body, for this slice the section component that holds it (#84): the LLM
 * Provider's rows open Settings › AI, the Trading Switch's and each Broker's Settings › Brokers,
 * and so on. The Plugins page's items open it at that item, without its own list (the board is
 * the list now).
 */
export default function SettingsPanel({ id }: { id: SettingsItemId }) {
  const panel = settingsPanelOf(id);
  switch (panel?.section) {
    case "ai":
      return <AiSection />;
    case "brokers":
      return <BrokersSection />;
    case "profile":
      return <ProfileSection />;
    case "market-data":
      return <MarketDataSection />;
    case "plugins":
      return <PluginsPage itemId={panel.pluginsItem} />;
    case "users":
      return <UsersSettings />;
    case "advanced":
      return <AdvancedSection />;
    default:
      return <p className="so-note">There is no such setting. Pick one from the board.</p>;
  }
}
