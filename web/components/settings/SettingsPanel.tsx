"use client";

import type { ReactNode } from "react";
import ApiTokenSettings from "./ApiTokenSettings";
import BrokerPluginPanel from "./BrokerPluginPanel";
import DraftPanel from "./DraftPanel";
import { MarketDataOrderPanel } from "./MarketDataSourceOrder";
import Body from "./PanelBody";
import PasskeySettings from "./PasskeySettings";
import PluginPanel from "./PluginPanel";
import { PasswordSettings, SessionSettings } from "./SignInSettings";
import UsersPanel, { SignUpPanel } from "./UsersSettings";
import type { SettingsItemId } from "../../lib/settingsBoard";
import { savesDraft } from "../../lib/settingsItemPanel";

/**
 * What draws an item's panel (#85, #86): `draft`, its Settings with one Save (DraftPanel; the
 * License Key's too); `broker`, a Broker Plugin's own (BrokerPluginPanel); `plugin`, a Plugin's,
 * an Admin's (PluginPanel); `market-data`, the order of Market Data Sources, with its own Save;
 * and the items that act straight away with their own buttons and no Save: `instant` (passkeys,
 * password, sessions, API Tokens) and the Admin's `sign-up` and `users`.
 */
export type SettingsPanelKind =
  | { kind: "draft" }
  | { kind: "broker"; pluginId: string }
  | { kind: "plugin"; pluginId: string }
  | { kind: "market-data" }
  | { kind: "instant"; item: (typeof INSTANT_ITEMS)[number] }
  | { kind: "sign-up" }
  | { kind: "users" };

const INSTANT_ITEMS = ["passkeys", "password", "sessions", "api-tokens"] as const;

/** Which panel an item has; undefined for an id that is no item. */
export function settingsPanelOf(id: SettingsItemId): SettingsPanelKind | undefined {
  if (id.startsWith("brokers/")) return { kind: "broker", pluginId: id.slice("brokers/".length) };
  if (id.startsWith("plugins/")) return { kind: "plugin", pluginId: id.slice("plugins/".length) };
  if (savesDraft(id)) return { kind: "draft" };
  if (id === "market-data-order") return { kind: "market-data" };
  if (id === "sign-up" || id === "users") return { kind: id };
  const instant = INSTANT_ITEMS.find((i) => i === id);
  if (instant) return { kind: "instant", item: instant };
  return undefined;
}

const INSTANT: Record<(typeof INSTANT_ITEMS)[number], () => ReactNode> = {
  passkeys: () => <PasskeySettings />,
  password: () => <PasswordSettings />,
  sessions: () => <SessionSettings />,
  "api-tokens": () => <ApiTokenSettings />,
};

/**
 * An item's panel inside SettingsShell's steel frame, under its title: its body, and for an item
 * with Settings to save, a foot with its one amber Save (#85).
 */
export default function SettingsPanel({ id }: { id: SettingsItemId }) {
  const panel = settingsPanelOf(id);
  switch (panel?.kind) {
    case "draft":
      return <DraftPanel id={id} />;
    case "broker":
      return <BrokerPluginPanel pluginId={panel.pluginId} />;
    case "plugin":
      return <PluginPanel pluginId={panel.pluginId} />;
    case "market-data":
      return <MarketDataOrderPanel />;
    case "instant":
      return <Body>{INSTANT[panel.item]()}</Body>;
    case "sign-up":
      return <SignUpPanel />;
    case "users":
      return <UsersPanel />;
    default:
      return (
        <Body>
          <p className="so-note">There is no such setting. Pick one from the board.</p>
        </Body>
      );
  }
}
