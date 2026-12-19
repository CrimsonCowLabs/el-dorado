// Run with `npm run test:scripts` (node's built-in test runner; no dependencies).
import { test } from "node:test";
import assert from "node:assert/strict";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { firstPartyPlugins, installPluginSet } from "./install-plugin-set.mjs";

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
    writeJson(join(pluginsDir, `p${i}`, "package.json"), { name, eldorado: { id: `p${i}`, pluginApi: 2 } });
    writeFileSync(join(pluginsDir, `p${i}`, "server.js"), "export default () => {};\n");
  });
  const configPath = join(dir, "eldorado.config.json");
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

test("a plugin with npm dependencies of its own fails, since only its folder is copied", () => {
  const paths = scratch(["plugin-b"], { plugins: ["plugin-b"] });
  writeJson(join(paths.pluginsDir, "p0", "package.json"), {
    name: "plugin-b",
    dependencies: { "@crimsoncowlabs/el-dorado-plugin-api": "file:../../packages/plugin-api", "left-pad": "^1.3.0" },
  });

  assert.throws(() => installPluginSet(paths), /plugin-b.*left-pad/);
});

test("a plugin may depend on the market calendar, which both images already install (ADR-0013)", () => {
  const paths = scratch(["plugin-b"], { plugins: ["plugin-b"] });
  writeJson(join(paths.pluginsDir, "p0", "package.json"), {
    name: "plugin-b",
    dependencies: { "@crimsoncowlabs/el-dorado-plugin-api": "file:../../packages/plugin-api", "@crimsoncowlabs/el-dorado-market-calendar": "file:../../packages/market-calendar" },
  });

  assert.deepEqual(installPluginSet(paths), ["plugin-b"]);
});

test("eldorado.batteries.json lists every first-party plugin, switched off", () => {
  // A Plugin declares its `eldorado` manifest; a folder without one (plugins/robinhood, only a
  // check script for now, #121) isn't a Plugin yet and stays out of the image.
  const isPlugin = ({ dir }) => JSON.parse(readFileSync(join(dir, "package.json"), "utf8")).eldorado !== undefined;
  const firstParty = [...firstPartyPlugins(join(repoRoot, "plugins"))].filter(([, plugin]) => isPlugin(plugin)).map(([name]) => name).sort();
  const batteries = JSON.parse(readFileSync(join(repoRoot, "eldorado.batteries.json"), "utf8"));

  assert.ok(firstParty.includes("@crimsoncowlabs/el-dorado-plugin-example"));
  assert.deepEqual(
    batteries.plugins.map((p) => p.name).sort(),
    firstParty
  );
  for (const entry of batteries.plugins) assert.equal(entry.enabled, false, `${entry.name} starts switched off`);
});
