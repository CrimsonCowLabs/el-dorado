import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";

// The Accounts page in the board world (#96): its own stylesheet stays under its root, so
// Settings, the Workspace and the TopBar are unchanged, and it gives gains and losses no colour.

const css = readFileSync(fileURLToPath(new URL("./accountsBoard.css", import.meta.url)), "utf8").replace(/\/\*[\s\S]*?\*\//g, "");
const selectors = [...css.matchAll(/(?:^|[{}])\s*([^{}@]+?)\s*\{/g)].flatMap((m) => m[1].split(/,(?![^(]*\))/).map((s) => s.trim()));

describe("accountsBoard.css", () => {
  it("keeps every rule under .accounts-board", () => {
    expect(selectors.length).toBeGreaterThan(10);
    for (const selector of selectors) expect(selector === ".accounts-board" || selector.startsWith(".accounts-board "), selector).toBe(true);
  });

  it("reads the board's tokens, never the terminal's green and red", () => {
    expect(css).not.toMatch(/var\(--(up|down)\)/);
    expect(css).not.toMatch(/#00c853|#ff3d3d/i);
  });
});
