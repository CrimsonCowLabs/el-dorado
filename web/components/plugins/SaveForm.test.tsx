import { describe, expect, it } from "vitest";
import { renderToStaticMarkup } from "react-dom/server";
import SaveForm from "./SaveForm";

// One item's own Save on the Plugins page (eodgooch/OpenTerminal#252), server-rendered to static markup like the
// other component tests here. It confirms a save the way the Settings modal does (eodgooch/OpenTerminal#244).

const render = (state: Partial<Parameters<typeof SaveForm>[0]> = {}) =>
  renderToStaticMarkup(
    <SaveForm label="License Key" dirty={false} saving={false} saveSucceeded={false} saveError={null} onSave={() => {}} {...state}>
      <input id="field" />
    </SaveForm>
  );

describe("SaveForm", () => {
  it("wraps the item's fields in a form named for it, with Save disabled until something changes", () => {
    const html = render();
    expect(html).toMatch(/<form aria-label="License Key"/);
    expect(html).toContain('<input id="field"/>');
    expect(html).toMatch(/<button type="submit"[^>]*disabled=""[^>]*>Save<\/button>/);
    expect(html).toContain("Changes apply to the next request.");
  });

  it("enables Save with unsaved edits, and shows it saving", () => {
    expect(render({ dirty: true })).not.toMatch(/<button type="submit"[^>]*disabled/);
    expect(render({ dirty: true, saving: true })).toMatch(/disabled=""[^>]*>Saving…</);
  });

  it("confirms a successful save until the next edit", () => {
    expect(render({ saveSucceeded: true })).toContain("✓ Settings saved");
    expect(render({ saveSucceeded: true, dirty: true })).not.toContain("Settings saved");
  });

  it("shows the item's own hint in place of the default one", () => {
    const html = render({ hint: "The order applies from the next request." });
    expect(html).toContain("The order applies from the next request.");
    expect(html).not.toContain("set by environment");
  });

  it("shows a failed save's error", () => {
    const html = render({ saveError: new Error("Couldn't reach the server"), dirty: true });
    expect(html).toContain("Couldn&#x27;t reach the server");
    expect(html).not.toContain("Settings saved");
  });
});
