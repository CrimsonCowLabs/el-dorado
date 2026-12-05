import { describe, expect, it } from "vitest";
import { tourCard, tourSteps } from "./tour";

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
});

describe("tourCard", () => {
  const chart = tourSteps().find((s) => s.id === "chart")!;
  const sidebar = tourSteps().find((s) => s.id === "sidebar")!;
  const ai = tourSteps().find((s) => s.id === "ai")!;

  it("points at a step's target when it's on screen, and offers nothing to add", () => {
    const card = tourCard(chart, { onScreen: true, aiConfigured: true });
    expect(card.centered).toBe(false);
    expect(card.addWidget).toBeUndefined();
    expect(card.title).toBe("Chart");
  });

  it("shows a centered card with Add it now when a widget's target isn't on screen", () => {
    const card = tourCard(chart, { onScreen: false, aiConfigured: true });
    expect(card.centered).toBe(true);
    expect(card.addWidget).toBe("chart");
    expect(card.body).toMatch(/isn't in your workspace/);
  });

  it("never offers Add it now for a step that has no widget", () => {
    const card = tourCard(sidebar, { onScreen: false, aiConfigured: true });
    expect(card.centered).toBe(true);
    expect(card.addWidget).toBeUndefined();
  });

  it("says AI isn't configured and links to Settings when no LLM Provider is set", () => {
    const card = tourCard(ai, { onScreen: true, aiConfigured: false });
    expect(card.openSettings).toBe(true);
    expect(card.body).toMatch(/no LLM Provider is configured/i);
    expect(tourCard(ai, { onScreen: true, aiConfigured: true }).openSettings).toBe(false);
  });

  it("only links to Settings from the AI step", () => {
    expect(tourCard(chart, { onScreen: true, aiConfigured: false }).openSettings).toBe(false);
  });
});
