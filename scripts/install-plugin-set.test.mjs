// Run with `npm run test:scripts` (node's built-in test runner; no dependencies).
import { test } from "node:test";
import assert from "node:assert/strict";
import { existsSync, mkdirSync, readFileSync, readdirSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { firstPartyPlugins, installPluginSet } from "./install-plugin-set.mjs";
import { tempDir } from "./tempDir.testSupport.mjs";

const repoRoot = join(dirname(fileURLToPath(import.meta.url)), "..");

function writeJson(file, value) {
  mkdirSync(dirname(file), { recursive: true });
  writeFileSync(file, JSON.stringify(value));
}

/** A scratch repo: plugins/<dir>/package.json for each given package name. */
function scratch(pluginNames, config) {
  const dir = tempDir("plugin-set-");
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

test("leaves out the maintainers' check scripts and the fakes the tests use (#132)", () => {
  const paths = scratch(["plugin-b"], { plugins: ["plugin-b"] });
  writeJson(join(paths.pluginsDir, "p0", "probe", "cli.js"), "places a real order");
  writeJson(join(paths.pluginsDir, "p0", "testing", "fake.js"), "a fake");

  installPluginSet(paths);

  assert.deepEqual(readdirSync(join(paths.nodeModulesDir, "plugin-b")).sort(), ["package.json", "server.js"]);
});

test("no shipped file of a first-party plugin needs one that is left out (#132)", () => {
  const pluginsDir = join(repoRoot, "plugins");
  const names = [...firstPartyPlugins(pluginsDir).keys()];
  const { configPath, nodeModulesDir } = scratch([], { plugins: names });
  installPluginSet({ configPath, pluginsDir, nodeModulesDir });

  for (const name of names) {
    const dir = join(nodeModulesDir, name);
    for (const file of readdirSync(dir).filter((f) => /\.[jt]sx?$/.test(f))) {
      for (const [, path] of readFileSync(join(dir, file), "utf8").matchAll(/(?:from|import)\s*\(?\s*"(\.[^"]+)"/g)) {
        assert.ok(existsSync(join(dir, path)), `${name}/${file} imports ${path}, which isn't shipped`);
      }
    }
  }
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

/** First-party plugins still being built, each with the issue that ships it in the image. That
 * issue takes its name off this list: the test fails while a plugin is both here and listed. */
const NOT_SHIPPED_YET = new Map([]);

/** The example plugin is the reference for Plugin authors, not something a user is offered, so
 * it is never in the image (#151). It is tried from source by listing it in eldorado.config.json. */
const EXAMPLE = "@crimsoncowlabs/el-dorado-plugin-example";

test("eldorado.batteries.json lists every first-party plugin, switched off, but the example and the ones not shipped yet", () => {
  const firstParty = [...firstPartyPlugins(join(repoRoot, "plugins")).keys()].sort();
  const batteries = JSON.parse(readFileSync(join(repoRoot, "eldorado.batteries.json"), "utf8"));
  const listed = batteries.plugins.map((p) => p.name);

  assert.ok(firstParty.includes(EXAMPLE));
  assert.ok(!listed.includes(EXAMPLE), "the example plugin is the reference for Plugin authors and is left out of the image");
  for (const name of NOT_SHIPPED_YET.keys()) assert.ok(firstParty.includes(name), `${name} isn't a plugin in plugins/`);
  assert.deepEqual(
    [...listed].sort(),
    firstParty.filter((name) => name !== EXAMPLE && !NOT_SHIPPED_YET.has(name))
  );
  for (const entry of batteries.plugins) assert.equal(entry.enabled, false, `${entry.name} starts switched off`);
});

test("a plugin's Docs link into the README names a section it has (#132)", () => {
  const headings = readFileSync(join(repoRoot, "README.md"), "utf8").matchAll(/^#+ (.+)$/gm);
  const anchors = new Set([...headings].map(([, text]) => text.toLowerCase().replace(/[^\w\- ]/g, "").replaceAll(" ", "-")));
  const linked = [];
  for (const { dir } of firstPartyPlugins(join(repoRoot, "plugins")).values()) {
    const { name, homepage = "" } = JSON.parse(readFileSync(join(dir, "package.json"), "utf8"));
    const [, anchor] = /^https:\/\/github\.com\/CrimsonCowLabs\/el-dorado#(.+)$/.exec(homepage) ?? [];
    if (!anchor) continue;
    linked.push(name);
    assert.ok(anchors.has(anchor), `${name} links to #${anchor}, which isn't in the README`);
  }
  for (const name of ["tastytrade", "robinhood"]) assert.ok(linked.includes(`@crimsoncowlabs/el-dorado-plugin-${name}`), name);
});

test("every first-party plugin could be installed in the image, shipped yet or not", () => {
  const pluginsDir = join(repoRoot, "plugins");
  const names = [...firstPartyPlugins(pluginsDir).keys()];
  const { configPath, nodeModulesDir } = scratch([], { plugins: names });

  assert.deepEqual(installPluginSet({ configPath, pluginsDir, nodeModulesDir }), names);
});
