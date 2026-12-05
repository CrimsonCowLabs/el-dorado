import { describe, expect, it } from "vitest";
import { renderToStaticMarkup } from "react-dom/server";
import PluginSettings from "./PluginSettings";
import type { PluginView } from "../../lib/pluginSettings";

// Settings › Plugins (ADR-0010, #176), server-rendered to static markup like the other
// component tests here.

const plugin = (id: string, enabled: boolean, source: PluginView["source"] = "default"): PluginView => ({
  id,
  name: `@acme/plugin-${id}`,
  enabled,
  source,
  editable: source !== "env",
});

const render = (plugins: PluginView[], draft = {}) =>
  renderToStaticMarkup(<PluginSettings plugins={plugins} draft={draft} onToggle={() => {}} />);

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

  it("says when a change reaches the workspace", () => {
    expect(render([plugin("example", true)])).toMatch(/next time the page loads/);
  });
});
