import { describe, expect, it } from "vitest";
import { renderToStaticMarkup } from "react-dom/server";
import SettingsFooter from "./SettingsFooter";

// The footer of a Settings page section (#51), server-rendered to static markup like the other component
// tests here. Saving Settings confirms that it saved (eodgooch/OpenTerminal#244).

const render = (state: Partial<Parameters<typeof SettingsFooter>[0]> = {}) =>
  renderToStaticMarkup(
    <SettingsFooter
      saveSucceeded={false}
      saveError={null}
      testWarning={null}
      dirty={false}
      saving={false}
      onDiscard={() => {}}
      {...state}
    />
  );

const buttons = (html: string) => [...html.matchAll(/<button[^>]*>([^<]*)<\/button>/g)].map((m) => m[1]);

describe("SettingsFooter", () => {
  it("shows the hint, Discard and Save before anything is saved", () => {
    const html = render({ dirty: true });
    expect(html).toContain("Changes apply to the next request.");
    expect(html).not.toContain("Settings saved");
    expect(buttons(html)).toEqual(["Discard", "Save"]);
    expect(html).not.toMatch(/<button[^>]*disabled/);
  });

  it("disables Discard and Save while nothing differs from what's saved", () => {
    const html = render({ dirty: false });
    expect(html).toMatch(/<button type="button"[^>]*disabled[^>]*>Discard</);
    expect(html).toMatch(/<button type="submit"[^>]*disabled/);
  });

  it("confirms a successful save in place of the hint", () => {
    const html = render({ saveSucceeded: true });
    expect(html).toContain("✓ Settings saved");
    expect(html).not.toContain("Changes apply to the next request.");
    expect(buttons(html)).toEqual(["Discard", "Save"]);
    expect(html).toMatch(/<button type="submit"[^>]*disabled/);
  });

  it("clears the confirmation once something is edited after the save, and Save is available again", () => {
    const html = render({ saveSucceeded: true, dirty: true });
    expect(html).not.toContain("Settings saved");
    expect(html).toContain("Changes apply to the next request.");
    expect(html).not.toMatch(/<button type="submit"[^>]*disabled/);
  });

  it("shows no leftover confirmation once the save is reset", () => {
    const html = render({ saveSucceeded: false, dirty: false });
    expect(html).not.toContain("Settings saved");
  });

  it("shows a failed save's error and no confirmation", () => {
    const html = render({ saveError: new Error("Couldn't save: bad value"), dirty: true });
    expect(html).toContain("Couldn&#x27;t save: bad value");
    expect(html).not.toContain("Settings saved");
  });

  it("warns about a failed connection test, which never disables Save", () => {
    const html = render({ testWarning: "The connection test failed.", dirty: true });
    expect(html).toContain("⚠ The connection test failed.");
    expect(html).not.toMatch(/<button type="submit"[^>]*disabled/);
  });

  it("disables Save while saving", () => {
    const html = render({ saving: true, dirty: true });
    expect(buttons(html)).toEqual(["Discard", "Saving…"]);
    expect(html).toMatch(/<button type="submit"[^>]*disabled/);
  });
});
