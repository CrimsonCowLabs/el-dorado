import { describe, expect, it } from "vitest";
import { renderToStaticMarkup } from "react-dom/server";
import PluginSettings from "./PluginSettings";
import type { PluginSettingsDraft, PluginSettingView, PluginView } from "../../lib/pluginSettings";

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

const render = (plugins: PluginView[], draft = {}, settingsDraft: PluginSettingsDraft = {}) =>
  renderToStaticMarkup(
    <PluginSettings
      plugins={plugins}
      draft={draft}
      onToggle={() => {}}
      settingsDraft={settingsDraft}
      onSettingChange={() => {}}
    />
  );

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

  it("says when a change reaches the workspace", () => {
    expect(render([plugin("example", true)])).toMatch(/next time the page loads/);
  });
});
