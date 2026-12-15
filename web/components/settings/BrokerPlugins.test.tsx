import { describe, expect, it } from "vitest";
import { renderToStaticMarkup } from "react-dom/server";
import { BrokerPluginCard } from "./BrokerPlugins";
import {
  brokersPagePlugins,
  buildPersonalPluginUpdate,
  type PluginSettingEdit,
  type PluginSettingView,
  type PluginView,
} from "../../lib/pluginSettings";

// Settings › Brokers' Plugins (ADR-0021, #65): each User's own Broker credentials, connection and
// Trade Grant, moved there from the Plugins page, which is an Admin's.

const base = { description: "", source: "default" as const, editable: true, required: false, missing: false };
const HOST: PluginSettingView = { ...base, key: "host", label: "Host", type: "text", value: "https://broker.test", perUser: false };
const TOKEN: PluginSettingView = { ...base, key: "token", label: "Your token", type: "secret", set: true, last4: "1111", perUser: true };

const plugin = (id: string, extra: Partial<PluginView> = {}): PluginView => ({
  id,
  name: id,
  description: "",
  enabled: true,
  source: "default",
  editable: true,
  settings: [],
  needsSetup: false,
  ...extra,
});

const render = (p: PluginView, state: { draft?: Record<string, PluginSettingEdit>; dirty?: boolean; saveSucceeded?: boolean } = {}) =>
  renderToStaticMarkup(
    <BrokerPluginCard
      plugin={p}
      settingsDraft={state.draft ?? {}}
      onSettingChange={() => {}}
      onTradeGrant={() => {}}
      onCheck={() => {}}
      dirty={state.dirty ?? false}
      saving={false}
      saveSucceeded={state.saveSucceeded ?? false}
      saveError={null}
      onSave={() => {}}
    />
  );

describe("brokersPagePlugins", () => {
  it("lists each switched-on plugin with per-user Settings or a Trade Grant to give, and no other", () => {
    const listed = brokersPagePlugins([
      plugin("broker", { settings: [HOST, TOKEN] }),
      plugin("bot", { tradeGrant: false }),
      plugin("data", { settings: [HOST] }),
      plugin("off", { enabled: false, settings: [TOKEN] }),
    ]);
    expect(listed.map((p) => p.id)).toEqual(["broker", "bot"]);
  });
});

describe("buildPersonalPluginUpdate", () => {
  it("sends only the User's own Settings, never a server one or the plugin's switch", () => {
    const broker = plugin("broker", { settings: [HOST, TOKEN] });
    expect(buildPersonalPluginUpdate(broker, { token: "new-token", host: "https://evil.test" })).toEqual({ broker: { token: "new-token" } });
    expect(buildPersonalPluginUpdate(broker, {})).toEqual({});
  });
});

describe("BrokerPluginCard", () => {
  it("draws the User's own credentials, never the server's, with a Save of its own", () => {
    const html = render(plugin("broker", { settings: [HOST, TOKEN] }), { dirty: true });
    expect(html).toContain("Your token");
    expect(html).toContain("1111");
    expect(html).not.toContain("Host");
    expect(html).toMatch(/<button type="button"[^>]*>Save broker<\/button>/);
    // It sits in the section's form, so it has none of its own.
    expect(html).not.toContain("<form");
  });

  it("shows the User's own connection with a Check", () => {
    const html = render(
      plugin("broker", { settings: [TOKEN], connection: { state: "ok", message: "connected, 1 account.", checkedAt: "2026-12-01T15:00:00.000Z" } })
    );
    expect(html).toContain("connected, 1 account.");
    expect(html).toContain("Check");
  });

  it("offers the User's own Trade Grant to a plugin that trades, off until they give it", () => {
    const off = render(plugin("bot", { tradeGrant: false }));
    expect(off).toContain("Trade Grant");
    expect(off).toMatch(/<input[^>]*id="plugin-bot-trade-grant"(?![^>]*checked)[^>]*>/);
    expect(render(plugin("bot", { tradeGrant: true }))).toMatch(/<input[^>]*id="plugin-bot-trade-grant"[^>]*checked/);
    expect(render(plugin("broker", { settings: [TOKEN] }))).not.toContain("Trade Grant");
  });

  it("lists the accounts the User has linked at its Broker", () => {
    const linked = [
      {
        id: 7,
        name: "My margin",
        accountType: "taxable" as const,
        cashBalance: null,
        cashUpdatedAt: null,
        link: {
          brokerId: "broker",
          accountId: "A1",
          accountName: "Margin",
          environment: "sandbox" as const,
          linkedAt: "2026-12-01T15:00:00.000Z",
          fillsFrom: null,
          fillsThrough: null,
          brokerAvailable: true,
        },
      },
    ];
    const html = renderToStaticMarkup(
      <BrokerPluginCard
        plugin={plugin("broker", { settings: [TOKEN] })}
        linked={linked}
        settingsDraft={{}}
        onSettingChange={() => {}}
        onTradeGrant={() => {}}
        onCheck={() => {}}
        dirty={false}
        saving={false}
        saveSucceeded={false}
        saveError={null}
        onSave={() => {}}
      />
    );
    expect(html).toContain("Your linked accounts:");
    expect(html).toContain("My margin");
    expect(html).toContain("Margin (sandbox)");
    expect(render(plugin("broker", { settings: [TOKEN] }))).not.toContain("Your linked accounts:");
  });

  it("confirms a save until the next edit", () => {

    expect(render(plugin("broker", { settings: [TOKEN] }), { saveSucceeded: true })).toContain("✓ Saved");
    expect(render(plugin("broker", { settings: [TOKEN] }), { saveSucceeded: true, dirty: true })).not.toContain("✓ Saved");
  });
});
