// Run with `npm run test:scripts` (node's built-in test runner; no dependencies).
import { test } from "node:test";
import assert from "node:assert/strict";
import { existsSync, mkdirSync, mkdtempSync, realpathSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { findBin } from "./find-bin.mjs";

/** A project dir with node_modules/<name>/package.json holding `pkg`. */
function projectWith(name, pkg) {
  const root = realpathSync(mkdtempSync(join(tmpdir(), "find-bin-")));
  const dir = join(root, "node_modules", name);
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, "package.json"), JSON.stringify({ name, version: "1.0.0", ...pkg }));
  return { root, dir };
}

test("finds the bin a package's package.json names in its bin map", () => {
  const { root, dir } = projectWith("tool", {
    bin: { tool: "./lib/cli/moved.js", t: "./lib/cli/moved.js" },
  });
  assert.equal(findBin("tool", root), join(dir, "lib", "cli", "moved.js"));
});

test("finds a bin given as a single string", () => {
  const { root, dir } = projectWith("tool", { bin: "./cli.js" });
  assert.equal(findBin("tool", root), join(dir, "cli.js"));
});

test("finds the bin even when the package's exports hide package.json", () => {
  const { root, dir } = projectWith("tool", {
    exports: { ".": "./index.js" },
    bin: { tool: "./bin/tool.js" },
  });
  assert.equal(findBin("tool", root), join(dir, "bin", "tool.js"));
});

test("fails clearly when the package has no bin of its name", () => {
  const { root } = projectWith("tool", { bin: { other: "./other.js" } });
  assert.throws(() => findBin("tool", root), /tool has no "tool" bin/);
});

test("fails clearly when the package isn't installed", () => {
  const root = mkdtempSync(join(tmpdir(), "find-bin-"));
  assert.throws(() => findBin("tool", root), /Cannot find package "tool".*npm install/s);
});

test("finds the installed concurrently's bin, which the root dev and start scripts run", () => {
  const bin = findBin("concurrently", join(import.meta.dirname, ".."));
  assert.ok(existsSync(bin), bin);
});
