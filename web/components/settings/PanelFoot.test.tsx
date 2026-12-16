import { describe, expect, it } from "vitest";
import { renderToStaticMarkup } from "react-dom/server";
import PanelFoot from "./PanelFoot";
import { panelStatus } from "../../lib/settingsItemPanel";

// The foot of a Settings item's panel (#85), which replaced the Settings page's footer (#51),
// server-rendered to static markup like the other component tests here. Saving confirms that it
// saved (eodgooch/OpenTerminal#244).

type State = { saved?: boolean; saveError?: Error | null; testFailed?: boolean; dirty?: boolean; saving?: boolean };

const render = ({ saved = false, saveError = null, testFailed = false, dirty = false, saving = false }: State = {}) =>
  renderToStaticMarkup(
    <PanelFoot
      status={panelStatus({
        saveError,
        saved,
        test: testFailed ? { ok: false, reason: "bad-key", message: "The key was refused." } : null,
      })}
      dirty={dirty}
      saving={saving}
      onDiscard={() => {}}
      actions={
        <button type="button" className="so-btn">
          Test connection
        </button>
      }
    />
  );

const buttons = (html: string) => [...html.matchAll(/<button[^>]*>([^<]*)<\/button>/g)].map((m) => m[1]);
const amberButtons = (html: string) => html.match(/<button[^>]*so-btn-primary/g) ?? [];

describe("PanelFoot", () => {
  it("shows the hint, Save, Discard and the secondary actions before anything is saved", () => {
    const html = render({ dirty: true });
    expect(html).toContain("Changes apply to the next request.");
    expect(html).not.toContain("Saved");
    expect(buttons(html)).toEqual(["Save", "Discard", "Test connection"]);
    expect(html).not.toMatch(/<button[^>]*disabled/);
  });

  it("has exactly one amber button, Save", () => {
    const html = render({ dirty: true });
    expect(amberButtons(html)).toHaveLength(1);
    expect(html).toMatch(/<button type="submit" class="so-btn so-btn-primary"[^>]*>Save</);
  });

  it("disables Discard and Save while nothing differs from what's saved", () => {
    const html = render({ dirty: false });
    expect(html).toMatch(/<button type="button"[^>]*disabled[^>]*>Discard</);
    expect(html).toMatch(/<button type="submit"[^>]*disabled/);
  });

  it("confirms a successful save in place of the hint", () => {
    const html = render({ saved: true });
    expect(html).toContain("✓ Saved");
    expect(html).not.toContain("Changes apply to the next request.");
    expect(html).toMatch(/<button type="submit"[^>]*disabled/);
  });

  it("shows no confirmation once the next edit resets the save, and Save is available again", () => {
    const html = render({ saved: false, dirty: true });
    expect(html).not.toContain("Saved");
    expect(html).toContain("Changes apply to the next request.");
    expect(html).not.toMatch(/<button type="submit"[^>]*disabled/);
  });

  it("shows a failed save's error in place, and no confirmation", () => {
    const html = render({ saveError: new Error("Couldn't save: bad value"), dirty: true });
    expect(html).toMatch(/class="so-error"[^>]*>Couldn&#x27;t save: bad value/);
    expect(html).not.toContain("Saved");
  });

  it("warns about a failed connection test, which never disables Save", () => {
    const html = render({ testFailed: true, dirty: true });
    expect(html).toMatch(/<p class="so-error" data-status="warning" role="alert">The key was refused. The connection test failed./);
    expect(html).not.toMatch(/<button type="submit"[^>]*disabled/);
  });

  it("disables Save while saving", () => {
    const html = render({ saving: true, dirty: true });
    expect(buttons(html)).toEqual(["Saving…", "Discard", "Test connection"]);
    expect(html).toMatch(/<button type="submit"[^>]*disabled/);
  });
});
