import { describe, expect, it } from "vitest";
import { renderToStaticMarkup } from "react-dom/server";
import PluginsList from "./PluginsList";
import type { PluginView } from "../../lib/pluginSettings";
import { pluginsPageList } from "../../lib/pluginsPage";
import { LICENSE_KEY_SETTING, type SettingView } from "../../lib/settingsForm";

// The Plugins page's list (eodgooch/OpenTerminal#252), server-rendered to static markup like the other component tests here.

const AT = "2026-12-05T18:30:00.000Z";
const plugin = (id: string, enabled = true, extra: Partial<PluginView> = {}): PluginView => ({
  id,
  name: `@acme/plugin-${id}`,
  description: "",
  enabled,
  source: "default",
  editable: true,
  settings: [],
  needsSetup: false,
  ...extra,
});
const licenseKey: SettingView = {
  name: LICENSE_KEY_SETTING,
  tier: "plugins",
  source: "default",
  editable: true,
  secret: true,
  set: false,
  last4: null,
};

const render = (plugins: PluginView[], currentId?: string, switching: string | null = null) =>
  renderToStaticMarkup(
    <PluginsList
      list={pluginsPageList(plugins, licenseKey)}
      currentId={currentId}
      onSwitch={() => {}}
      switching={switching}
      onNavigate={() => {}}
    />
  );

/** The markup of one row, from its data-item attribute to the next one. */
function row(html: string, id: string): string {
  const start = html.indexOf(`data-item="${id}"`);
  if (start === -1) throw new Error(`no row for ${id}`);
  const next = html.indexOf("data-item=", start + 1);
  return html.slice(start, next === -1 ? undefined : next);
}

describe("PluginsList", () => {
  it("groups the License Key and Market Data Sources under General, then the Plugins, each linking to its URL", () => {
    const html = render([plugin("example"), plugin("tastytrade")]);
    expect(html.indexOf("General")).toBeLessThan(html.indexOf('data-item="license-key"'));
    expect(row(html, "license-key")).toContain('href="/settings/plugins/license-key"');
    expect(row(html, "market-data")).toContain('href="/settings/plugins/market-data"');
    expect(html.indexOf('data-item="example"')).toBeLessThan(html.indexOf('data-item="tastytrade"'));
    expect(row(html, "tastytrade")).toContain('href="/settings/plugins/tastytrade"');
    expect(row(html, "tastytrade")).toContain("@acme/plugin-tastytrade");
  });

  it("marks the item shown", () => {
    expect(row(render([plugin("example")], "example"), "example")).toContain('aria-current="page"');
    expect(row(render([plugin("example")], "market-data"), "example")).not.toContain("aria-current");
  });

  it("gives each Plugin a switch showing whether it's on, disabled while it saves or when set by environment", () => {
    expect(row(render([plugin("a", true)]), "a")).toMatch(/<input[^>]*type="checkbox"[^>]*checked/);
    expect(row(render([plugin("a", false)]), "a")).not.toMatch(/<input[^>]*checked/);
    expect(row(render([plugin("a", false)]), "a")).toContain("Off");
    expect(row(render([plugin("a")], undefined, "a"), "a")).toMatch(/<input[^>]*disabled/);
    expect(row(render([plugin("a", true, { source: "env", editable: false })]), "a")).toMatch(/<input[^>]*disabled/);
  });

  it("shows each Plugin's status dot, with its state in words", () => {
    const html = render([
      plugin("off", false),
      plugin("unchecked", true, { connection: { state: "not-checked" } }),
      plugin("ok", true, { connection: { state: "ok", message: "fine", checkedAt: AT } }),
      plugin("bad", true, { status: "unreachable" }),
      plugin("plain", true),
    ]);
    const dot = (id: string) => row(html, id).match(/data-dot="([^"]+)"/)?.[1];
    expect(dot("off")).toBe("off");
    expect(dot("unchecked")).toBe("not-checked");
    expect(dot("ok")).toBe("connected");
    expect(dot("bad")).toBe("failed");
    expect(dot("plain")).toBe("nothing-to-check");
    expect(row(html, "unchecked")).toContain("on, not checked");
    expect(row(html, "plain")).toContain("on, nothing to check");
  });

  it("says when no Plugins are installed, and still lists Market Data Sources", () => {
    const html = render([]);
    expect(html).toContain("No plugins are installed");
    expect(html).toContain('data-item="market-data"');
    expect(html).not.toContain('data-item="license-key"');
  });
});

describe("PluginsList's needs setup (#40)", () => {
  it("shows needs setup on a switched-on Plugin's dot, in its own colour", () => {
    const html = row(render([plugin("a", true, { needsSetup: true, connection: { state: "ok", message: "ok", checkedAt: AT } })]), "a");
    expect(html).toContain('data-dot="needs-setup"');
    expect(html).toContain('class="needs-setup"');
    expect(html).toContain("needs setup");
  });
});
