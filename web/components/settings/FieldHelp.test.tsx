import { describe, expect, it } from "vitest";
import { renderToStaticMarkup } from "react-dom/server";
import FieldHelp from "./FieldHelp";

// The ⓘ beside a field on the Plugins page (eodgooch/OpenTerminal#253), server-rendered to static markup like the
// other component tests here. Its opening and closing are tested in lib/helpPopover.test.ts.

const render = (description: string) =>
  renderToStaticMarkup(<FieldHelp controlId="setting-plugin.example.topic" label="Proverb topic" description={description} />);

function button(html: string): string {
  const match = html.match(/<button[^>]*>ⓘ<\/button>/);
  if (!match) throw new Error("no ⓘ");
  return match[0];
}

function popover(html: string): string {
  const match = html.match(/<span[^>]*id="setting-plugin\.example\.topic-help"[^>]*>[^<]*<\/span>/);
  if (!match) throw new Error("no popover");
  return match[0];
}

describe("FieldHelp", () => {
  it("is an ⓘ button, named for its field, that doesn't submit the form", () => {
    const html = button(render("What the proverbs are about."));
    expect(html).toContain('type="button"');
    expect(html).toContain('aria-label="About Proverb topic"');
  });

  it("starts closed, its popover hidden but holding the description for screen readers", () => {
    const html = render("What the proverbs are about.");
    expect(button(html)).toContain('aria-expanded="false"');
    expect(button(html)).toContain('aria-controls="setting-plugin.example.topic-help"');
    expect(popover(html)).toContain("hidden");
    expect(popover(html)).toContain("What the proverbs are about.");
  });

  it("is a disclosure the ⓘ toggles, not a hover tooltip", () => {
    expect(popover(render("What the proverbs are about."))).not.toContain('role="tooltip"');
  });

  it("describes the ⓘ itself by the popover, so focusing it reads the description", () => {
    expect(button(render("What the proverbs are about."))).toContain('aria-describedby="setting-plugin.example.topic-help"');
  });

  it("never opens on hover: no title tooltip and no hover handler in its markup", () => {
    const html = render("What the proverbs are about.");
    expect(html).not.toContain("title=");
    expect(html).not.toMatch(/onmouse/i);
  });

  it("keeps the popover within its field, so it stays within a narrow screen", () => {
    expect(popover(render("What the proverbs are about."))).toMatch(/class="[^"]*\babsolute\b[^"]*\bleft-0\b[^"]*\bright-0\b/);
  });

  it("is nothing at all for a field with no description", () => {
    expect(render("")).toBe("");
    expect(render("   ")).toBe("");
  });
});
