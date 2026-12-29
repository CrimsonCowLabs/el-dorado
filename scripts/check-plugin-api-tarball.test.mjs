// Run with `npm run test:scripts` (node's built-in test runner; no dependencies).
import { test } from "node:test";
import assert from "node:assert/strict";
import { cpSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { basename, dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { checkPluginApiTarball } from "./check-plugin-api-tarball.mjs";

const pluginApiDir = join(dirname(fileURLToPath(import.meta.url)), "..", "packages", "plugin-api");

/** A copy of the Plugin API package to break, removed when the test ends. */
function scratchPackage(t) {
  const dir = mkdtempSync(join(tmpdir(), "plugin-api-copy-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  cpSync(pluginApiDir, dir, { recursive: true, filter: (path) => basename(path) !== "node_modules" });
  return dir;
}

function edit(file, from, to) {
  const before = readFileSync(file, "utf8");
  assert.ok(before.includes(from), `${file} has ${from}`);
  writeFileSync(file, before.replace(from, to));
}

test("the Plugin API package packs only its intended files, and a plugin typechecks against the tarball", () => {
  const { files } = checkPluginApiTarball(pluginApiDir);

  assert.deepEqual(files, ["LICENSE", "README.md", "index.d.ts", "index.js", "loader.d.ts", "loader.js", "package.json", "testing.d.ts", "testing.js"]);
});

test("a file that isn't meant to ship fails, naming it", (t) => {
  const dir = scratchPackage(t);
  edit(join(dir, "package.json"), '"index.js",', '"index.js", "loader.test.js", "tsconfig.json",');

  assert.throws(() => checkPluginApiTarball(dir), /shouldn't hold loader\.test\.js, tsconfig\.json/);
});

test("a missing file fails, naming it", (t) => {
  const dir = scratchPackage(t);
  rmSync(join(dir, "LICENSE"));

  assert.throws(() => checkPluginApiTarball(dir), /is missing LICENSE/);
});

test("types a plugin can't build against fail, with the compiler's error", (t) => {
  const dir = scratchPackage(t);
  edit(join(dir, "index.d.ts"), "export type ServerPluginEntry", "export type ServerEntry");

  assert.throws(() => checkPluginApiTarball(dir), /doesn't typecheck[^]*ServerPluginEntry/);
});

test("a PLUGIN_API_VERSION declared as another version than the manifest's fails", (t) => {
  const dir = scratchPackage(t);
  const manifest = join(dir, "package.json");
  writeFileSync(manifest, JSON.stringify({ ...JSON.parse(readFileSync(manifest, "utf8")), version: "2.999.0" }));

  assert.throws(() => checkPluginApiTarball(dir), /doesn't typecheck[^]*2\.999\.0/);
});
