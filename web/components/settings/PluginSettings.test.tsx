import { describe, expect, it } from "vitest";
import { renderToStaticMarkup } from "react-dom/server";
import PluginSettings from "./PluginSettings";
import type { PluginSettingsDraft, PluginSettingView, PluginView } from "../../lib/pluginSettings";
import { LICENSE_KEY_SETTING, type SettingView } from "../../lib/settingsForm";

// Settings › Plugins (ADR-0010, #176), server-rendered to static markup like the other
// component tests here.

const plugin = (id: string, enabled: boolean, source: PluginView["source"] = "default"): PluginView => ({
  id,
  name: `@acme/plugin-${id}`,
  enabled,
  source,
  editable: source !== "env",
  settings: [],
});

const render = (
  plugins: PluginView[],
  draft = {},
  settingsDraft: PluginSettingsDraft = {},
  licenseKey?: SettingView,
  licenseKeyDraft?: string | null
) =>
  renderToStaticMarkup(
    <PluginSettings
      plugins={plugins}
      draft={draft}
      onToggle={() => {}}
      settingsDraft={settingsDraft}
      onSettingChange={() => {}}
      licenseKey={licenseKey}
      licenseKeyDraft={licenseKeyDraft}
      onLicenseKeyChange={() => {}}
    />
  );

const licenseKey = (source: SettingView["source"], last4: string | null = "K9pQ"): SettingView => ({
  name: LICENSE_KEY_SETTING,
  tier: "plugins",
  source,
  editable: source !== "env",
  secret: true,
  set: source !== "default",
  last4: source === "default" ? null : last4,
});

/** The License Key's input, found by its id. */
function licenseKeyInput(html: string): string {
  const match = html.match(new RegExp(`<input[^>]*id="setting-${LICENSE_KEY_SETTING}"[^>]*>`));
  if (!match) throw new Error("no License Key field");
  return match[0];
}

/** The markup of one Plugin's block, from its data-plugin attribute to the next one. */
function block(html: string, id: string): string {
  const start = html.indexOf(`data-plugin="${id}"`);
  if (start === -1) throw new Error(`no block for ${id}`);
  const next = html.indexOf("data-plugin=", start + 1);
  return html.slice(start, next === -1 ? undefined : next);
}

const base = { description: "", source: "default" as const, editable: true };
const TOPIC: PluginSettingView = {
  ...base,
  key: "topic",
  label: "Proverb topic",
  description: "What the proverbs are about.",
  type: "select",
  options: [{ value: "any", label: "Any topic" }, { value: "risk", label: "Risk" }],
  value: "any",
};
const TOKEN: PluginSettingView = { ...base, key: "token", label: "Service token", type: "secret", set: true, last4: "9876", source: "stored" };
const LOUD: PluginSettingView = { ...base, key: "loud", label: "Shout it", type: "boolean", value: true };
const NAME: PluginSettingView = { ...base, key: "name", label: "Your name", type: "text", value: "Ada", source: "env", editable: false };

/** The on/off checkbox for one Plugin, found by its id. */
function toggle(html: string, id: string): string {
  const match = html.match(new RegExp(`<input[^>]*id="plugin-${id}-enabled"[^>]*>`));
  if (!match) throw new Error(`no switch for ${id}`);
  return match[0];
}

describe("PluginSettings", () => {
  it("shows an empty state, and no switches, with no plugins installed", () => {
    const html = render([]);
    expect(html).toContain("Plugins");
    expect(html).toContain("No plugins are installed");
    expect(html).not.toContain('type="checkbox"');
  });

  it("lists each installed plugin under its own heading, with a switch showing whether it's on", () => {
    const html = render([plugin("example", true), plugin("off", false, "stored")]);
    expect(html).toContain("@acme/plugin-example");
    expect(html).toContain("@acme/plugin-off");
    expect(toggle(html, "example")).toContain("checked");
    expect(toggle(html, "off")).not.toContain("checked");
    expect(html).toContain("saved");
  });

  it("shows the unsaved switch from the draft", () => {
    expect(toggle(render([plugin("example", true)], { example: false }), "example")).not.toContain("checked");
  });

  it("shows one switched by environment as such, and won't let it be switched", () => {
    const html = render([plugin("example", true, "env")]);
    expect(toggle(html, "example")).toContain("disabled");
    expect(html).toContain("set by environment");
  });

  it("draws each plugin's declared Settings under its own heading (#177)", () => {
    const html = render([{ ...plugin("example", true), settings: [TOPIC, TOKEN, LOUD] }, plugin("other", true)]);
    const example = block(html, "example");
    expect(example).toContain("Proverb topic");
    expect(example).toContain("What the proverbs are about.");
    expect(example).toMatch(/<select[^>]*id="setting-plugin\.example\.topic"/);
    expect(example).toContain("Any topic");
    expect(example).toContain("Service token");
    expect(example).toMatch(/<input[^>]*type="password"[^>]*id="setting-plugin\.example\.token"|<input[^>]*id="setting-plugin\.example\.token"[^>]*type="password"/);
    expect(example).toContain("saved · ••••9876");
    expect(example).toMatch(/<input[^>]*id="setting-plugin\.example\.loud"[^>]*checked/);
    expect(example).toContain("Shout it");
    expect(block(html, "other")).not.toContain("Proverb topic");
  });

  it("shows a Setting set by environment as such, and won't let it be edited", () => {
    const html = render([{ ...plugin("example", true), settings: [NAME] }]);
    expect(html).toMatch(/<input[^>]*id="setting-plugin\.example\.name"[^>]*disabled/);
    expect(html).toContain("set by environment");
    expect(html).toContain("Ada");
  });

  it("shows unsaved Setting edits from the draft, never a secret's saved value", () => {
    const html = render([{ ...plugin("example", true), settings: [TOPIC, TOKEN, LOUD] }], {}, { example: { topic: "risk", loud: false } });
    expect(html).toMatch(/<option value="risk" selected/);
    expect(html).not.toMatch(/<input[^>]*id="setting-plugin\.example\.loud"[^>]*checked/);
    expect(html).not.toMatch(/value="[^"]*9876/);
  });

  it("shows the License Key above the plugin list, as a write-only field (#179)", () => {
    const html = render([plugin("example", true)], {}, {}, licenseKey("stored"));
    expect(html).toContain("License Key");
    expect(html.indexOf("License Key")).toBeLessThan(html.indexOf('data-plugin="example"'));
    expect(licenseKeyInput(html)).toContain('type="password"');
    expect(licenseKeyInput(html)).not.toContain("disabled");
    expect(licenseKeyInput(html)).not.toMatch(/value="[^"]/);
    expect(html).toContain("saved · ••••K9pQ");
    expect(html).toContain(">Clear<");
    expect(html).toMatch(/one key/i);
  });

  it("shows a License Key set by environment as such, and won't let it be edited", () => {
    const html = render([plugin("example", true)], {}, {}, licenseKey("env"));
    expect(html).toContain("set by environment · ••••K9pQ");
    expect(licenseKeyInput(html)).toContain("disabled");
    expect(html).not.toContain(">Clear<");
  });

  it("shows a License Key about to be cleared", () => {
    expect(render([plugin("example", true)], {}, {}, licenseKey("stored"), null)).toContain("will be cleared when you save");
  });

  it("leaves the License Key out with no plugins installed, unless one is already set", () => {
    expect(render([], {}, {}, licenseKey("default"))).not.toContain("License Key");
    const set = render([], {}, {}, licenseKey("stored"));
    expect(set).toContain("License Key");
    expect(set).toContain("No plugins are installed");
  });

  it("says when a change reaches the workspace", () => {
    expect(render([plugin("example", true)])).toMatch(/next time the page loads/);
  });
});

describe("PluginSettings: a paid plugin's status (#180)", () => {
  const paid = (status: NonNullable<PluginView["status"]>): PluginView => ({ ...plugin("paid", true), status });
  const renderChecking = (plugins: PluginView[], checking: string | null) =>
    renderToStaticMarkup(
      <PluginSettings
        plugins={plugins}
        draft={{}}
        onToggle={() => {}}
        settingsDraft={{}}
        onSettingChange={() => {}}
        onLicenseKeyChange={() => {}}
        onCheck={() => {}}
        checking={checking}
      />
    );

  it("shows what the hosted API last said, in words", () => {
    expect(block(render([paid("active")]), "paid")).toMatch(/Status:.*active/);
    expect(block(render([paid("not-included")]), "paid")).toContain("not included in your license");
    expect(block(render([paid("unreachable")]), "paid")).toContain("unreachable");
    expect(block(render([paid("not-checked")]), "paid")).toContain("not checked yet");
    expect(block(render([paid("missing-key")]), "paid")).toContain("no License Key set");
  });

  it("offers a Check button that doesn't submit the form", () => {
    const html = block(render([paid("not-checked")]), "paid");
    expect(html).toMatch(/<button type="button"[^>]*>Check<\/button>/);
  });

  it("shows the Check under way, and disables it, while it runs", () => {
    const html = block(renderChecking([paid("not-checked")], "paid"), "paid");
    expect(html).toMatch(/<button type="button"[^>]*disabled=""[^>]*>Checking…<\/button>/);
  });

  it("shows no status row for a plugin without a statusPath", () => {
    const html = block(render([plugin("free", true)]), "free");
    expect(html).not.toContain("Status:");
    expect(html).not.toContain("Check");
  });
});

describe("PluginSettings: a plugin's connection check (#204)", () => {
  const broker = (connection: NonNullable<PluginView["connection"]>): PluginView => ({ ...plugin("broker", false), connection });
  const AT = "2026-12-05T18:30:00.000Z";

  it("says it hasn't been checked yet, with a Check button", () => {
    const html = block(render([broker({ state: "not-checked" })]), "broker");
    expect(html).toMatch(/Connection:.*not checked yet/);
    expect(html).toMatch(/<button type="button"[^>]*>Check<\/button>/);
  });

  it("shows the check's own words, whether it connected or not", () => {
    const ok = block(render([broker({ state: "ok", message: "Production: connected, 2 accounts.", checkedAt: AT })]), "broker");
    expect(ok).toMatch(/Connection:.*connected/);
    expect(ok).toContain("Production: connected, 2 accounts.");
    const failed = block(
      render([broker({ state: "failed", message: "tastytrade rejected the client secret or refresh token.", checkedAt: AT })]),
      "broker"
    );
    expect(failed).toMatch(/Connection:.*failed/);
    expect(failed).toContain("tastytrade rejected the client secret or refresh token.");
  });

  it("shows no connection row for a plugin without a check", () => {
    expect(block(render([plugin("free", true)]), "free")).not.toContain("Connection:");
  });
});

describe("PluginSettings: a trading plugin's Trade Grant (#203)", () => {
  const bot = (tradeGrant: boolean, enabled = true): PluginView => ({ ...plugin("bot", enabled), tradeGrant });
  const renderGrants = (plugins: PluginView[], tradeGrantsDraft = {}) =>
    renderToStaticMarkup(
      <PluginSettings
        plugins={plugins}
        draft={{}}
        onToggle={() => {}}
        settingsDraft={{}}
        onSettingChange={() => {}}
        onLicenseKeyChange={() => {}}
        tradeGrantsDraft={tradeGrantsDraft}
        onTradeGrantChange={() => {}}
      />
    );
  const grant = (html: string, id: string) => {
    const match = html.match(new RegExp(`<input[^>]*id="plugin-${id}-trade-grant"[^>]*>`));
    if (!match) throw new Error(`no Trade Grant for ${id}`);
    return match[0];
  };

  it("offers a Trade Grant, off, apart from the plugin's own switch, and says what it allows", () => {
    const html = block(renderGrants([bot(false)]), "bot");
    expect(grant(html, "bot")).not.toContain("checked");
    expect(toggle(html, "bot")).toContain("checked");
    expect(html).toContain("Trade Grant");
    expect(html).toMatch(/place, replace and cancel orders/);
  });

  it("shows a saved grant, and the unsaved choice from the draft", () => {
    expect(grant(renderGrants([bot(true)]), "bot")).toContain("checked");
    expect(grant(renderGrants([bot(true)], { bot: false }), "bot")).not.toContain("checked");
  });

  it("offers none to a plugin that doesn't trade", () => {
    expect(renderGrants([plugin("example", true)])).not.toContain("Trade Grant");
  });
});
