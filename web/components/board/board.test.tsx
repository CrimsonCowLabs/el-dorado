import { describe, expect, it } from "vitest";
import { existsSync, readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";

// The board world's shared scope (#82): board.css carries the faces, the --so- tokens and the
// shared component classes under the .board-world root, so a signed-in page (Settings) opts in
// with that one class and no .signed-out ancestor. signedOut.css keeps only the signed-out
// pages' shell, every rule of it under .signed-out.

const BOARD_CSS = fileURLToPath(new URL("./board.css", import.meta.url));
const SIGNED_OUT_CSS = fileURLToPath(new URL("../auth/signedOut.css", import.meta.url));

type Rule = { selectors: string[]; body: string; at: string | null };

/** The style rules of a flat stylesheet (rules, @media blocks and @keyframes; no nesting beyond that). */
function parse(css: string): { rules: Rule[]; atBlocks: { name: string; body: string }[] } {
  const src = css.replace(/\/\*[\s\S]*?\*\//g, "");
  const rules: Rule[] = [];
  const atBlocks: { name: string; body: string }[] = [];
  let i = 0;
  const block = (from: number): number => {
    // Index just past the brace that closes the block opened at `from`.
    let depth = 0;
    for (let j = from; j < src.length; j++) {
      if (src[j] === "{") depth++;
      else if (src[j] === "}" && --depth === 0) return j + 1;
    }
    throw new Error("unbalanced braces");
  };
  const walk = (start: number, end: number, at: string | null) => {
    i = start;
    while (i < end) {
      const open = src.indexOf("{", i);
      if (open === -1 || open >= end) break;
      const prelude = src.slice(i, open).trim();
      const close = block(open);
      const body = src.slice(open + 1, close - 1);
      if (prelude.startsWith("@media")) {
        walk(open + 1, close - 1, prelude);
      } else if (prelude.startsWith("@")) {
        atBlocks.push({ name: prelude, body });
      } else {
        rules.push({ selectors: prelude.split(",").map((s) => s.trim()), body, at });
      }
      i = close;
    }
  };
  walk(0, src.length, null);
  return { rules, atBlocks };
}

const board = parse(readFileSync(BOARD_CSS, "utf8"));
const signedOut = parse(readFileSync(SIGNED_OUT_CSS, "utf8"));
const rootRule = board.rules.find((r) => r.selectors.length === 1 && r.selectors[0] === ".board-world");

/** The custom properties a rule body declares. */
const declared = (body: string) => [...body.matchAll(/(--so-[\w-]+)\s*:/g)].map((m) => m[1]);

describe("board.css, the board world's shared scope", () => {
  it("declares every token on the .board-world root", () => {
    expect(rootRule).toBeDefined();
    const tokens = declared(rootRule!.body);
    for (const name of ["--so-face-board", "--so-face-form", "--so-ground", "--so-steel-fill", "--so-amber", "--so-red-lamp"]) {
      expect(tokens).toContain(name);
    }
    // No other rule declares a token, so nothing needs a second ancestor to read them.
    for (const rule of [...board.rules, ...signedOut.rules].filter((r) => r !== rootRule)) {
      expect(declared(rule.body), rule.selectors.join(", ")).toEqual([]);
    }
  });

  it("gives every token a page reads a declaration on the root, bar the flip's inline timings", () => {
    const tokens = new Set(declared(rootRule!.body));
    const inline = new Set(["--so-flip-ms", "--so-flip-delay"]);
    const read = [...board.rules, ...signedOut.rules].flatMap((r) => [...r.body.matchAll(/var\((--so-[\w-]+)/g)].map((m) => m[1]));
    for (const name of read) if (!inline.has(name)) expect(tokens.has(name), name).toBe(true);
  });

  it("needs no .signed-out ancestor: every rule is the root, under it, or an so- class", () => {
    for (const rule of board.rules) {
      for (const selector of rule.selectors) {
        expect(selector, selector).not.toContain(".signed-out");
        expect(selector === ".board-world" || selector.startsWith(".board-world ") || selector.startsWith(".so-"), selector).toBe(true);
      }
    }
  });

  it("carries the shared component classes: panel, field, buttons, link, error, note and lamp", () => {
    const selectors = board.rules.flatMap((r) => r.selectors);
    for (const cls of [".so-panel", ".so-panel-title", ".so-field", '.board-world input:not([type="checkbox"]):not([type="radio"])', ".so-btn", ".so-btn-primary", ".so-link", ".so-error", ".so-note", ".so-lamp", ".so-flap-cell"]) {
      expect(selectors, cls).toContain(cls);
    }
  });

  it("holds the two faces, self-hosted beside it", () => {
    const faces = board.atBlocks.filter((b) => b.name === "@font-face");
    expect(new Set(faces.map((f) => /font-family:\s*"([^"]+)"/.exec(f.body)?.[1]))).toEqual(new Set(["Barlow Condensed", "Public Sans"]));
    for (const face of faces) {
      const url = /url\("([^"]+)"\)/.exec(face.body)?.[1];
      expect(url).toBeDefined();
      expect(existsSync(fileURLToPath(new URL(url!, new URL("./board.css", import.meta.url)))), url).toBe(true);
    }
  });
});

describe("signedOut.css, the signed-out pages' shell", () => {
  it("keeps every rule under .signed-out, and no faces or tokens of its own", () => {
    expect(signedOut.atBlocks.filter((b) => b.name === "@font-face")).toEqual([]);
    for (const rule of signedOut.rules) {
      for (const selector of rule.selectors) {
        expect(selector === ".signed-out" || selector.startsWith(".signed-out "), selector).toBe(true);
      }
    }
  });

  it("keeps the shell's own classes: the screen, the wordmark and the session board", () => {
    const selectors = signedOut.rules.flatMap((r) => r.selectors).join(" ");
    for (const cls of [".so-screen", ".so-wordmark", ".so-welcome", ".so-board"]) expect(selectors).toContain(cls);
  });
});
