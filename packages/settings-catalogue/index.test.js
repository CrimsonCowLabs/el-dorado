import { describe, expect, it } from "vitest";
import {
  FIXED_SETTINGS_ITEMS,
  PERSONAL_ITEMS,
  SERVER_ITEMS,
  SETTINGS_GROUPS,
  settingsCatalogue,
  settingsItemGroup,
  settingsItemHref,
} from "./index.js";

// The settings catalogue (#219): the Settings board's items, which the board and the server read.

/** @param {Partial<import("./index.js").CataloguePlugin> & { id: string }} p */
const plugin = (p) => ({ name: `@crimsoncowlabs/el-dorado-plugin-${p.id}`, enabled: true, trades: false, settings: [], ...p });

const tastytrade = plugin({
  id: "tastytrade",
  trades: true,
  settings: [
    { key: "username", label: "Username", type: "text", perUser: true },
    { key: "password", label: "Password", type: "secret", perUser: true },
    { key: "clientSecret", label: "Client secret", type: "secret", perUser: false },
    { key: "region", label: "Region", type: "select", perUser: false },
  ],
});
const example = plugin({ id: "example", settings: [{ key: "greeting", label: "Greeting", type: "text", perUser: false }] });

describe("settingsCatalogue", () => {
  it("gives a User who isn't an Admin the Personal items alone, in board order", () => {
    const ids = settingsCatalogue({ admin: false, plugins: [] }).map((i) => i.id);
    expect(ids).toEqual([...PERSONAL_ITEMS]);
    expect(settingsCatalogue({ admin: undefined, plugins: [] }).map((i) => i.id)).toEqual(ids);
  });

  it("gives an Admin the Server items too, after the Personal ones", () => {
    expect(settingsCatalogue({ admin: true, plugins: [] }).map((i) => i.id)).toEqual([...PERSONAL_ITEMS, ...SERVER_ITEMS]);
  });

  it("puts a Broker item after the Trading Switch for each switched-on Broker Plugin, and a Plugin item after the Market data order for each Plugin", () => {
    const off = plugin({ id: "robinhood", enabled: false, trades: true });
    const ids = settingsCatalogue({ admin: true, plugins: [tastytrade, example, off] }).map((i) => i.id);
    expect(ids.slice(0, 5)).toEqual(["llm-provider", "llm-advanced", "trading-switch", "brokers/tastytrade", "alert-delivery"]);
    const at = ids.indexOf("market-data-order");
    expect(ids.slice(at + 1, at + 4)).toEqual(["plugins/tastytrade", "plugins/example", "plugins/robinhood"]);
    expect(ids).not.toContain("brokers/robinhood");
    expect(ids).not.toContain("brokers/example");
  });

  it("gives a Broker item the Plugin's per-user Settings, secret ones marked, and its Trade Grant, which the assistant may only revoke", () => {
    const broker = settingsCatalogue({ admin: false, plugins: [tastytrade] }).find((i) => i.id === "brokers/tastytrade");
    expect(broker).toEqual({
      id: "brokers/tastytrade",
      name: "tastytrade",
      group: "personal",
      href: "/settings/brokers/tastytrade",
      settings: [
        { kind: "plugin", pluginId: "tastytrade", key: "username", label: "Username", secret: false, perUser: true },
        { kind: "plugin", pluginId: "tastytrade", key: "password", label: "Password", secret: true, perUser: true },
        { kind: "trade-grant", pluginId: "tastytrade", secret: false, refused: { topic: "trade-grant-give", onlyTo: ["not given"] } },
      ],
    });
  });

  it("gives a Plugin item its switch and its server Settings, and names a Broker Plugin's as the Plugin", () => {
    const items = settingsCatalogue({ admin: true, plugins: [tastytrade, example] });
    expect(items.find((i) => i.id === "plugins/tastytrade")).toEqual({
      id: "plugins/tastytrade",
      name: "tastytrade Plugin",
      group: "server",
      href: "/settings/plugins/tastytrade",
      settings: [
        { kind: "plugin-enabled", pluginId: "tastytrade", secret: false, proposable: true },
        { kind: "plugin", pluginId: "tastytrade", key: "clientSecret", label: "Client secret", secret: true, perUser: false },
        { kind: "plugin", pluginId: "tastytrade", key: "region", label: "Region", secret: false, perUser: false },
      ],
    });
    expect(items.find((i) => i.id === "plugins/example")?.name).toBe("example");
  });

  it("encodes a Plugin id in its item's URL", () => {
    const scoped = plugin({ id: "@acme/x", name: "@acme/x" });
    expect(settingsCatalogue({ admin: true, plugins: [scoped] }).find((i) => i.id === "plugins/@acme/x")?.href).toBe(
      "/settings/plugins/%40acme%2Fx"
    );
  });
});

describe("the fixed items", () => {
  it("each have a unique id, a name, their group's URL and the group settingsItemGroup gives", () => {
    expect(new Set(FIXED_SETTINGS_ITEMS.map((i) => i.id)).size).toBe(FIXED_SETTINGS_ITEMS.length);
    for (const item of FIXED_SETTINGS_ITEMS) {
      expect(item.name, item.id).not.toBe("");
      expect(item.href).toBe(settingsItemHref(item.id));
      expect(settingsItemGroup(item.id)).toBe(item.group);
    }
  });

  it("hold each core Setting once, marking the keys and tokens secret", () => {
    const settings = FIXED_SETTINGS_ITEMS.flatMap((i) => i.settings);
    const names = settings.flatMap((s) => (s.kind === "core" ? [s.name] : []));
    expect(new Set(names).size).toBe(names.length);
    const secret = settings.filter((s) => s.secret).map((s) => (s.kind === "core" ? s.name : ""));
    expect(secret.sort()).toEqual(
      [
        "ANTHROPIC_API_KEY",
        "BARGO_API_KEY",
        "ELDORADO_LICENSE_KEY",
        "FINNHUB_API_KEY",
        "GROQ_API_KEY",
        "NTFY_ACCESS_TOKEN",
        "OLLAMA_API_KEY",
        "TELEGRAM_BOT_TOKEN",
      ].sort()
    );
  });

  it("let an Admin's assistant propose only Shared AI, the Market data order and switching a Plugin of the Server items (#223, #225)", () => {
    const proposable = FIXED_SETTINGS_ITEMS.filter((i) => i.group === "server").flatMap((i) =>
      i.settings.filter((s) => "proposable" in s && s.proposable).map((s) => `${i.id}:${s.kind === "core" ? s.name : s.kind === "market-data-order" ? s.dataKind : s.kind}`)
    );
    expect(proposable).toEqual(["market-data-order:quotes", "market-data-order:priceBars", "market-data-order:optionChains", "shared-ai:SHARED_AI"]);
    // Never a secret, nor a Personal item's Setting (a Personal item is the User's own already).
    const all = FIXED_SETTINGS_ITEMS.flatMap((i) => i.settings.map((s) => ({ i, s })));
    for (const { i, s } of all) if ("proposable" in s && s.proposable) expect(i.group === "server" && !s.secret, i.id).toBe(true);
    // A Plugin's server item proposes switching it on or off (#225), none of its own Settings.
    const items = settingsCatalogue({ admin: true, plugins: [tastytrade] });
    const pluginItem = items.find((i) => i.id === "plugins/tastytrade");
    expect(pluginItem?.settings.filter((s) => "proposable" in s && s.proposable).map((s) => s.kind)).toEqual(["plugin-enabled"]);
  });

  it("names the board's two groups Personal and Server", () => {
    expect(SETTINGS_GROUPS.map((g) => g.label)).toEqual(["Personal", "Server"]);
  });
});
