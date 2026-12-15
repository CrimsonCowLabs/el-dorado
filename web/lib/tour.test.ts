import { describe, expect, it } from "vitest";
import { hasNewTourSteps, pluginTourSteps, tourCard, tourSteps, withTourStepsSeen } from "./tour";

describe("tourSteps", () => {
  it("walks the seven built-in steps in the order ADR-0010 gives", () => {
    expect(tourSteps().map((s) => s.id)).toEqual([
      "sidebar",
      "command-palette",
      "chart",
      "watchlist",
      "portfolio",
      "ai",
      "topbar",
    ]);
  });

  it("puts extra steps, such as a Plugin's, after the AI step and before the TopBar", () => {
    const ids = tourSteps([{ id: "plugin-x", target: "plugin-x-table", title: "X", body: "x" }]).map((s) => s.id);
    expect(ids.slice(-3)).toEqual(["ai", "plugin-x", "topbar"]);
  });

  it("describes the TopBar's tabs and user menu on its step, not the ⚙ and ? it replaced (#52)", () => {
    const topbar = tourSteps().find((s) => s.id === "topbar");
    expect(topbar?.body).toContain("Workspace, the Accounts page and Settings");
    expect(topbar?.body).toContain("menu under your username");
    expect(topbar?.body).toContain("Sign out");
    expect(topbar?.body).not.toContain("⚙");
  });

  it("names the Settings and Plugins commands on the Command Palette step (eodgooch/OpenTerminal#255)", () => {
    const palette = tourSteps().find((s) => s.id === "command-palette");
    expect(palette?.body).toContain("Type a command such as Settings or Plugins to run it.");
  });
});

describe("tourCard", () => {
  const chart = tourSteps().find((s) => s.id === "chart")!;
  const sidebar = tourSteps().find((s) => s.id === "sidebar")!;
  const ai = tourSteps().find((s) => s.id === "ai")!;

  it("points at a step's target when it's on screen, and offers nothing to add", () => {
    const card = tourCard(chart, { onScreen: true, aiConfigured: true });
    expect(card.addWidget).toBeUndefined();
    expect(card.title).toBe("Chart");
    expect(card.body).not.toMatch(/isn't in your workspace/);
  });

  it("offers Add it now, and says why, when a widget's target isn't on screen", () => {
    const card = tourCard(chart, { onScreen: false, aiConfigured: true });
    expect(card.addWidget).toBe("chart");
    expect(card.body).toMatch(/isn't in your workspace/);
  });

  it("never offers Add it now for a step that has no widget", () => {
    expect(tourCard(sidebar, { onScreen: false, aiConfigured: true }).addWidget).toBeUndefined();
  });

  it("says AI isn't configured and links to Settings when no LLM Provider is set", () => {
    const card = tourCard(ai, { onScreen: true, aiConfigured: false });
    expect(card.openSettings).toBe(true);
    expect(card.body).toMatch(/no LLM Provider is configured/i);
    expect(tourCard(ai, { onScreen: true, aiConfigured: true }).openSettings).toBe(false);
  });

  it("only links to Settings from a step that needs an LLM Provider", () => {
    expect(tourCard(chart, { onScreen: true, aiConfigured: false }).openSettings).toBe(false);
    const pluginAi = { id: "p", target: "p", title: "P", body: "p", needsLlmProvider: true };
    expect(tourCard(pluginAi, { onScreen: true, aiConfigured: false }).openSettings).toBe(true);
  });
});

// Plugins' tour steps (Plugin API 1.1.0, eodgooch/OpenTerminal#178).
describe("pluginTourSteps", () => {
  const a = { id: "a.one", target: "a-one", title: "A", body: "a", widget: "a-widget", pluginId: "a" };
  const b = { id: "b.one", target: "b-one", title: "B", body: "b", pluginId: "b" };

  it("keeps the steps of switched-on plugins, in order, between the AI and TopBar steps", () => {
    const ids = tourSteps(pluginTourSteps([a, b], new Set())).map((s) => s.id);
    expect(ids.slice(-4)).toEqual(["ai", "a.one", "b.one", "topbar"]);
  });

  it("skips a switched-off plugin's steps", () => {
    expect(pluginTourSteps([a, b], new Set(["a"])).map((s) => s.id)).toEqual(["b.one"]);
  });

  it("skips every plugin's steps until the page knows which plugins are on", () => {
    expect(pluginTourSteps([a, b], undefined)).toEqual([]);
  });

  it("gives a plugin step whose target is off screen Add it now for the plugin's widget", () => {
    const [step] = pluginTourSteps([a], new Set());
    expect(tourCard(step, { onScreen: false, aiConfigured: true }).addWidget).toBe("a-widget");
  });
});

describe("hasNewTourSteps", () => {
  it("is false with no plugin steps", () => {
    expect(hasNewTourSteps([], [])).toBe(false);
  });

  it("is true while a step hasn't been seen in a Tour", () => {
    expect(hasNewTourSteps(["a.one", "b.one"], ["a.one"])).toBe(true);
  });

  it("is false once every step has been seen, even if seen steps are now switched off", () => {
    expect(hasNewTourSteps(["a.one"], ["a.one", "b.one"])).toBe(false);
  });
});

describe("withTourStepsSeen", () => {
  it("adds the steps just toured to those seen before, once each", () => {
    expect(withTourStepsSeen(["b.one"], ["a.one", "b.one"])).toEqual(["b.one", "a.one"]);
  });
});
