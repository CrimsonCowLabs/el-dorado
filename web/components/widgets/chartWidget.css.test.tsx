import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

// DESIGN.md (#176): no drop shadow on any surface. The chart's menus and panels float over the
// chart on their face and a Steel Low edge instead; the only box-shadow left is the focus ring's inset line.
const css = readFileSync(fileURLToPath(new URL("./chartWidget.css", import.meta.url)), "utf8").replace(/\/\*[\s\S]*?\*\//g, "");

/** Each rule's selector and body, for a flat stylesheet. */
const rules = [...css.matchAll(/([^{}]+)\{([^{}]*)\}/g)].map((m) => ({ selector: m[1].trim(), body: m[2] }));

describe("chartWidget.css", () => {
  it("casts no drop shadow: a box-shadow is only ever inset", () => {
    for (const { selector, body } of rules) {
      for (const [, value] of body.matchAll(/box-shadow\s*:\s*([^;]+);/g)) {
        for (const layer of value.split(/,(?![^(]*\))/)) expect(layer.trim(), selector).toMatch(/^inset\b|^none$/);
      }
    }
  });

  it("edges each floating menu and panel in Steel Low, to stand off the chart", () => {
    for (const cls of [".chart-menu", ".chart-overlay-tip", ".chart-drawing-menu", ".chart-drawing-panel"]) {
      const rule = rules.find((r) => r.selector === `.chart-widget ${cls}`);
      expect(rule, cls).toBeDefined();
      expect(rule!.body, cls).toMatch(/border:\s*1px solid var\(--cw-steel-lo\);/);
    }
  });
});
