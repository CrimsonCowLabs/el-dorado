import { describe, expect, it } from "vitest";
import { renderToStaticMarkup } from "react-dom/server";
import { BrokerPluginPanelView } from "./BrokerPluginPanel";
import {
  brokersPagePlugins,
  buildPersonalPluginUpdate,
  type PluginSettingEdit,
  type PluginSettingView,
  type PluginView,
} from "../../lib/pluginSettings";

// A Broker Plugin's panel (ADR-0021, #65, #85): each User's own Broker credentials, connection and
// Trade Grant, moved there from the Plugins page, which is an Admin's, saved with the panel's one
// amber Save.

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

type State = {
  draft?: Record<string, PluginSettingEdit>;
  dirty?: boolean;
  saved?: boolean;
  saveError?: Error | null;
  linked?: Parameters<typeof BrokerPluginPanelView>[0]["linked"];
};

const render = (p: PluginView, state: State = {}) =>
  renderToStaticMarkup(
    <BrokerPluginPanelView
      plugin={p}
      linked={state.linked}
      settingsDraft={state.draft ?? {}}
      onSettingChange={() => {}}
      onTradeGrant={() => {}}
      onCheck={() => {}}
      dirty={state.dirty ?? false}
      saving={false}
      saved={state.saved ?? false}
      saveError={state.saveError ?? null}
      onSave={() => {}}
      onDiscard={() => {}}
    />
  );
const amberButtons = (html: string) => html.match(/<button[^>]*so-btn-primary/g) ?? [];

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

describe("BrokerPluginPanelView", () => {
  it("shows a Setting the plugin saves itself as set or not, with nothing to type or clear (#124)", () => {
    const SIGN_IN: PluginSettingView = { ...TOKEN, key: "sign_in", label: "Acme sign-in", description: "Kept by Sign in with Acme.", managed: true };
    const html = render(plugin("broker", { settings: [SIGN_IN] }));
    expect(html).toContain("Acme sign-in");
    expect(html).toContain("Kept by Sign in with Acme.");
    expect(html).toContain('data-managed="set"');
    expect(html).not.toContain("<input");
    expect(html).not.toContain("Clear");
    expect(html).not.toContain("1111");
    expect(render(plugin("broker", { settings: [{ ...SIGN_IN, set: false } as PluginSettingView] }))).toContain("not set");
  });

  it("draws the User's own credentials, never the server's, in a form with one amber Save", () => {
    const html = render(plugin("broker", { settings: [HOST, TOKEN] }), { dirty: true });
    expect(html).toContain("Your token");
    expect(html).toContain("1111");
    expect(html).not.toContain("Host");
    expect(html).toContain("<form");
    expect(html).toMatch(/<button type="submit"[^>]*so-btn-primary[^>]*>Save<\/button>/);
    expect(amberButtons(html)).toHaveLength(1);
    expect(html).toMatch(/<button type="button" class="so-btn"[^>]*>Discard<\/button>/);
  });

  it("disables Save and Discard while nothing differs from what's saved", () => {
    const html = render(plugin("broker", { settings: [TOKEN] }));
    expect(html).toMatch(/<button type="submit"[^>]*disabled[^>]*>Save</);
    expect(html).toMatch(/<button type="button"[^>]*disabled[^>]*>Discard</);
  });

  it("has no Save for a Plugin with only a Trade Grant, which applies at once", () => {
    const html = render(plugin("bot", { tradeGrant: false }));
    expect(html).not.toContain(">Save<");
    expect(html).not.toContain("<form");
    expect(amberButtons(html)).toHaveLength(0);
  });

  it("shows a failed save's error in its status line", () => {
    const html = render(plugin("broker", { settings: [TOKEN] }), { dirty: true, saveError: new Error("Refused") });
    expect(html).toMatch(/class="so-error"[^>]*>Refused/);
  });

  it("shows the User's own connection with a steel Check beside Save", () => {
    const html = render(
      plugin("broker", { settings: [TOKEN], connection: { state: "ok", message: "connected, 1 account.", checkedAt: "2026-12-01T15:00:00.000Z" } })
    );
    expect(html).toContain("connected, 1 account.");
    expect(html).toMatch(/<button type="button" class="so-btn"[^>]*>Check<\/button>/);
    expect(amberButtons(html)).toHaveLength(1);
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
    const html = render(plugin("broker", { settings: [TOKEN] }), { linked });
    expect(html).toContain("Your linked accounts");
    expect(html).toContain("My margin");
    expect(html).toContain("Margin (sandbox)");
    expect(render(plugin("broker", { settings: [TOKEN] }))).not.toContain("Your linked accounts");
  });

  it("confirms a save until the next edit", () => {
    expect(render(plugin("broker", { settings: [TOKEN] }), { saved: true })).toContain("✓ Saved");
    expect(render(plugin("broker", { settings: [TOKEN] }), { saved: true, dirty: true })).not.toContain("✓ Saved");
  });
});
