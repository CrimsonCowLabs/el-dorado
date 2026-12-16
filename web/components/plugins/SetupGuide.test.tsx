import { describe, expect, it } from "vitest";
import { renderToStaticMarkup } from "react-dom/server";
import SetupGuide from "./SetupGuide";
import type { PluginSetupGuide } from "../../lib/pluginsPage";

// A Plugin's setup guide (Plugin API 2.4.0, #42), server-rendered to static markup like the
// other component tests here. Expanding a complete one is in SetupGuide.expand.test.tsx.

const OPEN: PluginSetupGuide = {
  steps: [
    { number: 1, text: "Make an account.", url: "https://example.com/sign-up", tick: "info" },
    { number: 2, text: "Paste your token.", tick: "done" },
    { number: 3, text: "Press Check.", tick: "todo" },
  ],
  complete: false,
};
const COMPLETE: PluginSetupGuide = {
  steps: OPEN.steps.map((s) => (s.tick === "todo" ? { ...s, tick: "done" } : s)),
  complete: true,
};

const render = (guide: PluginSetupGuide) => renderToStaticMarkup(<SetupGuide pluginId="a" guide={guide} />);
const steps = (html: string) => [...html.matchAll(/<li[^>]*data-step="(\w+)"[^>]*>(.*?)<\/li>/g)].map((m) => [m[1], m[2]]);

describe("SetupGuide", () => {
  it("lists the steps in order, numbered, each with its tick", () => {
    const listed = steps(render(OPEN));
    expect(listed.map(([tick]) => tick)).toEqual(["info", "done", "todo"]);
    expect(listed[0][1]).toContain("1. Make an account.");
    expect(listed[1][1]).toContain("2. Paste your token.");
    expect(listed[1][1]).toContain("(done)");
    expect(listed[2][1]).toContain("(not done yet)");
    expect(listed[0][1]).not.toMatch(/\((not )?done/);
  });

  // #92: the board's lamps rather than glyphs, each step's state still in words for a screen reader.
  it("leads each step with the board's lamp: lit done, unlit to do, red failed, none for information", () => {
    const failed: PluginSetupGuide = { steps: [...OPEN.steps, { number: 4, text: "Connect.", tick: "failed" }], complete: false };
    const listed = steps(render(failed));
    const lamp = (html: string) => html.match(/<span class="so-lamp"([^>]*)><\/span>/)?.[1] ?? "";
    expect(listed.map(([, html]) => lamp(html).match(/data-lamp="(\w+)"/)?.[1] ?? null)).toEqual([null, "lit", "unlit", "failing"]);
    expect(lamp(listed[0][1])).toContain("data-no-lamp");
    for (const [, html] of listed) {
      expect(lamp(html)).toContain('aria-hidden="true"');
      expect(html).not.toMatch(/[✓○·]/);
    }
    expect(listed[3][1]).toContain("(failed)");
  });

  it("links a step's url as Open ↗ after its sentence, in a new tab, with noopener noreferrer", () => {
    const [, first] = steps(render(OPEN))[0];
    const link = first.match(/<a [^>]*>Open ↗<\/a>/)?.[0];
    expect(link).toContain('href="https://example.com/sign-up"');
    expect(link).toContain('target="_blank"');
    expect(link).toContain('rel="noopener noreferrer"');
    expect(first.indexOf("Make an account.")).toBeLessThan(first.indexOf("Open ↗"));
    expect(steps(render(OPEN))[1][1]).not.toContain("Open ↗");
  });

  it("shows the steps while any step that can tick hasn't", () => {
    const html = render(OPEN);
    expect(html).toContain('data-setup-guide="steps"');
    expect(html).not.toContain("Setup complete");
  });

  it("collapses to one line once every step that can tick has, with a button to show the steps", () => {
    const html = render(COMPLETE);
    expect(html).toContain('data-setup-guide="complete"');
    expect(html.replace(/<[^>]+>/g, "")).toBe("Setup complete — show steps");
    expect(html).toContain('<span class="so-lamp" data-lamp="lit" aria-hidden="true"></span>');
    expect(html).toMatch(/<button type="button"[^>]*aria-expanded="false"[^>]*>show steps<\/button>/);
    expect(html).not.toContain("<li");
  });
});
