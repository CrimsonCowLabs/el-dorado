"use client";

import type { ReactNode } from "react";
import ApiTokenSettings from "./ApiTokenSettings";
import BrokerPluginPanel from "./BrokerPluginPanel";
import DraftPanel from "./DraftPanel";
import PasskeySettings from "./PasskeySettings";
import { PasswordSettings, SessionSettings } from "./SignInSettings";
import UsersSettings from "./UsersSettings";
import PluginsPage from "../plugins/PluginsPage";
import { LICENSE_KEY_ITEM, MARKET_DATA_ITEM } from "../../lib/pluginsPage";
import type { SettingsItemId } from "../../lib/settingsBoard";
import { savesDraft } from "../../lib/settingsItemPanel";

/**
 * What draws an item's panel (#85): `draft`, its Settings with one Save (DraftPanel); `broker`, a
 * Broker Plugin's own (BrokerPluginPanel); `instant`, an item that acts straight away with its own
 * buttons and no Save (passkeys, password, sessions, API Tokens); and, until #86 moves them into
 * the panel model, `plugins` (the Plugins page at that item) and `users` (Sign-up and Users).
 */
export type SettingsPanelKind =
  | { kind: "draft" }
  | { kind: "broker"; pluginId: string }
  | { kind: "instant"; item: "passkeys" | "password" | "sessions" | "api-tokens" }
  | { kind: "plugins"; pluginsItem: string }
  | { kind: "users" };

const INSTANT_ITEMS = ["passkeys", "password", "sessions", "api-tokens"] as const;

/** Which panel an item has; undefined for an id that is no item. */
export function settingsPanelOf(id: SettingsItemId): SettingsPanelKind | undefined {
  if (id.startsWith("brokers/")) return { kind: "broker", pluginId: id.slice("brokers/".length) };
  if (id.startsWith("plugins/")) return { kind: "plugins", pluginsItem: id.slice("plugins/".length) };
  if (savesDraft(id)) return { kind: "draft" };
  const instant = INSTANT_ITEMS.find((i) => i === id);
  if (instant) return { kind: "instant", item: instant };
  if (id === "market-data-order") return { kind: "plugins", pluginsItem: MARKET_DATA_ITEM };
  if (id === "license-key") return { kind: "plugins", pluginsItem: LICENSE_KEY_ITEM };
  if (id === "sign-up" || id === "users") return { kind: "users" };
  return undefined;
}

const INSTANT: Record<(typeof INSTANT_ITEMS)[number], () => ReactNode> = {
  passkeys: () => <PasskeySettings />,
  password: () => <PasswordSettings />,
  sessions: () => <SessionSettings />,
  "api-tokens": () => <ApiTokenSettings />,
};

/** A panel's body when the component inside draws no body of its own. */
function Body({ children }: { children: ReactNode }) {
  return <div className="so-panel-body settings-panel-body">{children}</div>;
}

/**
 * An item's panel inside SettingsShell's steel frame, under its title: its body, and for an item
 * with Settings to save, a foot with its one amber Save (#85). The Plugins page's items open it
 * at that item, without its own list (the board is the list now).
 */
export default function SettingsPanel({ id }: { id: SettingsItemId }) {
  const panel = settingsPanelOf(id);
  switch (panel?.kind) {
    case "draft":
      return <DraftPanel id={id} />;
    case "broker":
      return <BrokerPluginPanel pluginId={panel.pluginId} />;
    case "instant":
      return <Body>{INSTANT[panel.item]()}</Body>;
    case "plugins":
      return (
        <Body>
          <PluginsPage itemId={panel.pluginsItem} />
        </Body>
      );
    case "users":
      return (
        <Body>
          <UsersSettings />
        </Body>
      );
    default:
      return (
        <Body>
          <p className="so-note">There is no such setting. Pick one from the board.</p>
        </Body>
      );
  }
}
