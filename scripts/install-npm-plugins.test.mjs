// Run with `npm run test:scripts` (node's built-in test runner; no dependencies).
// Each plugin installed here is a tarball `npm pack` made, given as its version, so the tests
// run npm itself but need no network.
import { test } from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, readlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { installNpmPlugins } from "./install-npm-plugins.mjs";

process.env.npm_config_offline = "true";

const repoRoot = join(dirname(fileURLToPath(import.meta.url)), "..");
const PLUGIN_API = "@crimsoncowlabs/el-dorado-plugin-api";

const readJson = (file) => JSON.parse(readFileSync(file, "utf8"));

function writeJson(file, value) {
  mkdirSync(dirname(file), { recursive: true });
  writeFileSync(file, JSON.stringify(value));
}

/** Packs a package with this package.json, and returns its tarball as a `file:` version. */
function pack(packageJson) {
  const dir = mkdtempSync(join(tmpdir(), "npm-plugin-"));
  writeJson(join(dir, "package.json"), { version: "1.0.0", ...packageJson });
  writeFileSync(join(dir, "server.js"), "export default () => {};\n");
  const [{ filename }] = JSON.parse(execFileSync("npm", ["pack", "--json"], { cwd: dir, encoding: "utf8" }));
  return `file:${join(dir, filename)}`;
}

/** An image overlay: the extra list, and the config the chosen plugin set left (none if stock). */
function overlay(extra, config) {
  const dir = mkdtempSync(join(tmpdir(), "npm-plugins-"));
  const extraPath = join(dir, "eldorado.extra.json");
  const configPath = join(dir, "out", "eldorado.config.json");
  writeJson(extraPath, extra);
  if (config) writeJson(configPath, config);
  return { extraPath, configPath, nodeModulesDir: join(dir, "out", "app", "node_modules"), pluginApiDir: join(repoRoot, "packages", "plugin-api") };
}

test("installs each extra plugin and adds it to the config after the plugin set's, on or off as listed", () => {
  const paths = overlay(
    { plugins: [{ name: "@acme/plugin-a", version: pack({ name: "@acme/plugin-a" }), enabled: false }, { name: "plugin-b", version: pack({ name: "plugin-b", version: "2.3.4" }) }] },
    { plugins: [{ name: "first-party", enabled: false }] }
  );

  assert.deepEqual(installNpmPlugins(paths), ["@acme/plugin-a@1.0.0", "plugin-b@2.3.4"]);

  assert.ok(existsSync(join(paths.nodeModulesDir, "@acme", "plugin-a", "server.js")));
  assert.ok(existsSync(join(paths.nodeModulesDir, "plugin-b", "server.js")));
  assert.deepEqual(readJson(paths.configPath), {
    plugins: [
      { name: "first-party", enabled: false },
      { name: "@acme/plugin-a", enabled: false },
      { name: "plugin-b", enabled: true },
    ],
  });
});

test("a plugin never gets its own copy of the Plugin API, whatever version it asks for", () => {
  const paths = overlay({
    plugins: [
      { name: "peer", version: pack({ name: "peer", peerDependencies: { [PLUGIN_API]: "^2.0.0", react: "^19.0.0" } }) },
      { name: "other-major", version: pack({ name: "other-major", peerDependencies: { [PLUGIN_API]: "^1.0.0" } }) },
      { name: "direct", version: pack({ name: "direct", dependencies: { [PLUGIN_API]: "^2.0.0" } }) },
    ],
  });

  // Offline: npm would fail if it looked for any of these versions in the registry.
  installNpmPlugins(paths);

  assert.deepEqual(readdirSync(paths.nodeModulesDir).sort(), ["direct", "other-major", "peer"]);
  assert.ok(!existsSync(join(paths.nodeModulesDir, "direct", "node_modules", PLUGIN_API)));
});

test("a plugin's own dependencies are installed inside it, so they can't replace the app's", () => {
  const inner = pack({ name: "inner", version: "4.0.0", bin: "server.js" });
  const helper = pack({ name: "helper", dependencies: { inner } });
  const paths = overlay({ plugins: [{ name: "plugin-b", version: pack({ name: "plugin-b", dependencies: { helper } }) }] });

  installNpmPlugins(paths);

  assert.deepEqual(readdirSync(paths.nodeModulesDir), ["plugin-b"]);
  const nested = join(paths.nodeModulesDir, "plugin-b", "node_modules", "helper", "node_modules");
  assert.equal(readJson(join(nested, "inner", "package.json")).version, "4.0.0");
  assert.equal(readlinkSync(join(nested, ".bin", "inner")), "../inner/server.js", "links still work once copied into the image");
});

test("an empty list leaves both plugin sets as they are: no npm install, no config in a stock image", () => {
  const stock = overlay({ plugins: [] });
  assert.deepEqual(installNpmPlugins(stock), []);
  assert.ok(!existsSync(dirname(stock.configPath)));

  const batteries = overlay({ plugins: [] }, { plugins: ["first-party"] });
  const before = readFileSync(batteries.configPath, "utf8");
  installNpmPlugins(batteries);
  assert.equal(readFileSync(batteries.configPath, "utf8"), before);
  assert.ok(!existsSync(batteries.nodeModulesDir));
});

test("a mistake in the list fails the build, naming the file and the entry", () => {
  const install = (...plugins) => () => installNpmPlugins(overlay({ plugins }, { plugins: ["first-party"] }));

  assert.throws(install("plugin-b@1.2.3"), /eldorado\.extra\.json: "plugins\[0\]" must be an npm package name/);
  assert.throws(install("plugin-b", { name: "plugin-c", version: 2 }), /eldorado\.extra\.json: "plugins\[1\]\.version" must be/);
  assert.throws(install({ name: "plugin-c", version: "" }), /"plugins\[0\]\.version" must be/);
  assert.throws(install({ name: "plugin-c", verison: "1" }), /"plugins\[0\]" has an unknown key "verison" \(expected "name", "version" and "enabled"\)/);
  assert.throws(install({ name: "first-party", enabled: true }), /eldorado\.extra\.json lists "first-party", which this image already includes/);
});

test("eldorado.extra.json is empty in the repo, so by default the images hold only their plugin set", () => {
  assert.deepEqual(readJson(join(repoRoot, "eldorado.extra.json")), { plugins: [] });
});

test("both Dockerfiles choose and install the plugins with the same steps, so Docker runs them once for both images", () => {
  const pluginSteps = (image) => {
    const [steps, rest] = readFileSync(join(repoRoot, image, "Dockerfile"), "utf8").split("\n# Which commit this image is built from");
    assert.ok(rest && steps.includes("install-npm-plugins.mjs"), `${image}/Dockerfile installs the extra plugins first`);
    return steps;
  };

  assert.equal(pluginSteps("server"), pluginSteps("web"));
});
