import { describe, expect, it } from "vitest";
import { renderToStaticMarkup } from "react-dom/server";
import LicenseKeyPane from "./LicenseKeyPane";
import { LICENSE_KEY_SETTING, type SettingView } from "../../lib/settingsForm";

// The License Key on the Plugins page (eodgooch/OpenTerminal#179, eodgooch/OpenTerminal#252), server-rendered to static markup like the
// other component tests here.

const licenseKey = (source: SettingView["source"], last4: string | null = "K9pQ"): SettingView => ({
  name: LICENSE_KEY_SETTING,
  tier: "plugins",
  source,
  editable: source !== "env",
  secret: true,
  set: source !== "default",
  last4: source === "default" ? null : last4,
});

const render = (key: SettingView, draft?: string | null, state: { dirty?: boolean; saveSucceeded?: boolean } = {}) =>
  renderToStaticMarkup(
    <LicenseKeyPane
      licenseKey={key}
      draft={draft}
      onChange={() => {}}
      dirty={state.dirty ?? false}
      saving={false}
      saveSucceeded={state.saveSucceeded ?? false}
      saveError={null}
      onSave={() => {}}
    />
  );

function licenseKeyInput(html: string): string {
  const match = html.match(new RegExp(`<input[^>]*id="setting-${LICENSE_KEY_SETTING}"[^>]*>`));
  if (!match) throw new Error("no License Key field");
  return match[0];
}

describe("LicenseKeyPane", () => {
  it("shows the License Key as a write-only field, saying it's one key for every plugin", () => {
    const html = render(licenseKey("stored"));
    expect(html).toContain("License Key");
    expect(licenseKeyInput(html)).toContain('type="password"');
    expect(licenseKeyInput(html)).not.toContain("disabled");
    expect(licenseKeyInput(html)).not.toMatch(/value="[^"]/);
    expect(html).toContain("saved · ••••K9pQ");
    expect(html).toContain(">Clear<");
  });

  it("puts what the License Key is behind an ⓘ beside it, announced as the field's description", () => {
    const html = render(licenseKey("stored"));
    const help = `setting-${LICENSE_KEY_SETTING}-help`;
    expect(html).toMatch(/<button[^>]*aria-label="About License Key"[^>]*>ⓘ<\/button>/);
    expect(licenseKeyInput(html)).toContain(`aria-describedby="${help}"`);
    expect(html).toMatch(new RegExp(`<span[^>]*id="${help}"[^>]*hidden=""[^>]*>One key for every paid plugin`));
    expect(html).not.toMatch(/<span class="dim">One key/);
  });

  it("shows a License Key set by environment as such, and won't let it be edited", () => {
    const html = render(licenseKey("env"));
    expect(html).toContain("set by environment · ••••K9pQ");
    expect(licenseKeyInput(html)).toContain("disabled");
    expect(html).not.toContain(">Clear<");
  });

  it("shows a License Key about to be cleared", () => {
    expect(render(licenseKey("stored"), null, { dirty: true })).toContain("will be cleared when you save");
  });

  it("has its own Save, which confirms the save the way the Settings modal does (eodgooch/OpenTerminal#244)", () => {
    expect(render(licenseKey("stored"), "new-key", { dirty: true })).toMatch(/<button type="submit"[^>]*>Save<\/button>/);
    expect(render(licenseKey("stored"), undefined, { saveSucceeded: true })).toContain("✓ Settings saved");
  });
});
