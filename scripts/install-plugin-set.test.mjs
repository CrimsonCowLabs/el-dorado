// Run with `npm run test:scripts` (node's built-in test runner; no dependencies).
import { test } from "node:test";
import assert from "node:assert/strict";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { installPluginSet } from "./install-plugin-set.mjs";

const repoRoot = join(dirname(fileURLToPath(import.meta.url)), "..");

function writeJson(file, value) {
  mkdirSync(dirname(file), { recursive: true });
  writeFileSync(file, JSON.stringify(value));
}

/** A scratch repo: plugins/<dir>/package.json for each given package name. */
function scratch(pluginNames, config) {
  const dir = mkdtempSync(join(tmpdir(), "plugin-set-"));
  const pluginsDir = join(dir, "plugins");
  pluginNames.forEach((name, i) => {
    writeJson(join(pluginsDir, `p${i}`, "package.json"), { name, openterminal: { id: `p${i}`, pluginApi: 1 } });
    writeFileSync(join(pluginsDir, `p${i}`, "server.js"), "export default () => {};\n");
  });
  const configPath = join(dir, "openterminal.config.json");
  if (config !== undefined) writeJson(configPath, config);
  return { configPath, pluginsDir, nodeModulesDir: join(dir, "out", "node_modules") };
}

test("installs each listed plugin into node_modules under its package name", () => {
  const paths = scratch(["@acme/plugin-a", "plugin-b"], { plugins: [{ name: "@acme/plugin-a", enabled: false }] });

  const installed = installPluginSet(paths);

  assert.deepEqual(installed, ["@acme/plugin-a"]);
  const target = join(paths.nodeModulesDir, "@acme", "plugin-a");
  assert.equal(JSON.parse(readFileSync(join(target, "package.json"), "utf8")).name, "@acme/plugin-a");
  assert.ok(existsSync(join(target, "server.js")));
  assert.ok(!existsSync(join(paths.nodeModulesDir, "plugin-b")), "an unlisted plugin is not installed");
});

test("a missing config installs nothing", () => {
  const paths = scratch(["plugin-b"], undefined);

  assert.deepEqual(installPluginSet(paths), []);
  assert.ok(!existsSync(paths.nodeModulesDir));
});

test("a listed plugin that isn't in the plugins folder fails, naming it", () => {
  const paths = scratch(["plugin-b"], { plugins: ["plugin-missing"] });

  assert.throws(() => installPluginSet(paths), /plugin-missing/);
});

test("leaves out the plugin's own node_modules and test files", () => {
  const paths = scratch(["plugin-b"], { plugins: ["plugin-b"] });
  writeJson(join(paths.pluginsDir, "p0", "node_modules", "react", "package.json"), { name: "react" });
  writeFileSync(join(paths.pluginsDir, "p0", "server.test.js"), "");

  installPluginSet(paths);

  assert.deepEqual(readdirSync(join(paths.nodeModulesDir, "plugin-b")).sort(), ["package.json", "server.js"]);
});

test("openterminal.batteries.json lists every first-party plugin, switched off", () => {
  const firstParty = readdirSync(join(repoRoot, "plugins"))
    .filter((dir) => existsSync(join(repoRoot, "plugins", dir, "package.json")))
    .map((dir) => JSON.parse(readFileSync(join(repoRoot, "plugins", dir, "package.json"), "utf8")).name)
    .sort();
  const batteries = JSON.parse(readFileSync(join(repoRoot, "openterminal.batteries.json"), "utf8"));

  assert.ok(firstParty.includes("@openterminal/plugin-example"));
  assert.deepEqual(
    batteries.plugins.map((p) => p.name).sort(),
    firstParty
  );
  for (const entry of batteries.plugins) assert.deepEqual(entry, { name: entry.name, enabled: false });
});
