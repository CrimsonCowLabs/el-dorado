// Run with `npm run test:scripts` (node's built-in test runner; no network: the registry is a stub).
import { test } from "node:test";
import assert from "node:assert/strict";
import { cpSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { basename, dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { guardPluginApiRelease, npmVersions } from "./plugin-api-release-guard.mjs";

const pluginApiDir = join(dirname(fileURLToPath(import.meta.url)), "..", "packages", "plugin-api");
const manifest = JSON.parse(readFileSync(join(pluginApiDir, "package.json"), "utf8"));
const NAME = manifest.name;
const VERSION = manifest.version;

/** A registry that has never heard of the package: npm answers 404 for it as a whole. */
const unpublished = async () => null;

/** A registry that has these versions of the package. */
const publishedAs =
  (...versions) =>
  async () =>
    versions;

/** A copy of the Plugin API package with the given versions, removed when the test ends. */
function packageAt(t, { manifestVersion, constantVersion }) {
  const dir = mkdtempSync(join(tmpdir(), "plugin-api-release-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  cpSync(pluginApiDir, dir, { recursive: true, filter: (path) => basename(path) !== "node_modules" });
  writeFileSync(join(dir, "package.json"), JSON.stringify({ ...manifest, version: manifestVersion }));
  const index = join(dir, "index.js");
  const declaration = `PLUGIN_API_VERSION = "${VERSION}"`;
  const before = readFileSync(index, "utf8");
  assert.ok(before.includes(declaration), `index.js has ${declaration}`);
  writeFileSync(index, before.replace(declaration, `PLUGIN_API_VERSION = "${constantVersion}"`));
  return dir;
}

test("a tag naming the package's version, not yet on npm, may publish as latest", async (t) => {
  const packageDir = packageAt(t, { manifestVersion: "2.12.0", constantVersion: "2.12.0" });

  const release = await guardPluginApiRelease({ tag: "plugin-api-v2.12.0", packageDir, lookup: unpublished });

  assert.deepEqual(release, { name: NAME, version: "2.12.0", distTag: "latest" });
});

test("a tag naming another version than the package's fails, naming both", async () => {
  await assert.rejects(
    guardPluginApiRelease({ tag: "plugin-api-v2.99.0", packageDir: pluginApiDir, lookup: unpublished }),
    new RegExp(`plugin-api-v2\\.99\\.0 names 2\\.99\\.0, but the package's manifest is ${VERSION.replaceAll(".", "\\.")}`)
  );
});

test("a PLUGIN_API_VERSION that isn't the tag's version fails, naming it, even when the manifest matches", async (t) => {
  const packageDir = packageAt(t, { manifestVersion: "2.12.0", constantVersion: "2.11.0" });

  await assert.rejects(
    guardPluginApiRelease({ tag: "plugin-api-v2.12.0", packageDir, lookup: unpublished }),
    /plugin-api-v2\.12\.0 names 2\.12\.0, but PLUGIN_API_VERSION is 2\.11\.0/
  );
});

test("a version already on npm fails, so re-running a release publishes nothing", async () => {
  await assert.rejects(
    guardPluginApiRelease({ tag: `plugin-api-v${VERSION}`, packageDir: pluginApiDir, lookup: publishedAs("2.10.0", VERSION) }),
    new RegExp(`${NAME}@${VERSION.replaceAll(".", "\\.")} is already on npm`)
  );
});

test("a package already on npm, but not at this version, may publish", async () => {
  const release = await guardPluginApiRelease({
    tag: `plugin-api-v${VERSION}`,
    packageDir: pluginApiDir,
    lookup: publishedAs("2.11.0-rc.0", "2.10.0"),
  });

  assert.equal(release.version, VERSION);
});

test("asks the registry about the package by its name", async () => {
  const asked = [];
  await guardPluginApiRelease({
    tag: `plugin-api-v${VERSION}`,
    packageDir: pluginApiDir,
    lookup: async (name) => (asked.push(name), null),
  });

  assert.deepEqual(asked, [NAME]);
});

test("a registry that can't answer fails rather than guessing", async () => {
  await assert.rejects(
    guardPluginApiRelease({
      tag: `plugin-api-v${VERSION}`,
      packageDir: pluginApiDir,
      lookup: async () => {
        throw new Error("npm answered 503");
      },
    }),
    /npm answered 503/
  );
});

test("a tag that isn't plugin-api-vX.Y.Z fails, saying what one looks like", async () => {
  for (const tag of [`v${VERSION}`, `plugin-api-${VERSION}`, "plugin-api-v", "plugin-api-v2.11", `plugin-api-v${VERSION} `, ""]) {
    await assert.rejects(
      guardPluginApiRelease({ tag, packageDir: pluginApiDir, lookup: unpublished }),
      /isn't a Plugin API release tag, such as plugin-api-v2\.11\.0/,
      `"${tag}" is refused`
    );
  }
});

test("a prerelease publishes as next, so it never becomes what npm install gets", async (t) => {
  const packageDir = packageAt(t, { manifestVersion: "3.0.0-rc.0", constantVersion: "3.0.0-rc.0" });

  const release = await guardPluginApiRelease({ tag: "plugin-api-v3.0.0-rc.0", packageDir, lookup: publishedAs(VERSION) });

  assert.deepEqual(release, { name: NAME, version: "3.0.0-rc.0", distTag: "next" });
});

/** A stand-in for fetch that answers every request the same way, recording the URLs asked for. */
function stubFetch(status, body) {
  const urls = [];
  const fetch = async (url) => {
    urls.push(String(url));
    return new Response(JSON.stringify(body), { status });
  };
  return { fetch, urls };
}

test("npm's versions of a package are the keys of its registry document", async () => {
  const { fetch, urls } = stubFetch(200, { name: NAME, versions: { "2.10.0": {}, "2.11.0": {} } });

  assert.deepEqual(await npmVersions(NAME, fetch), ["2.10.0", "2.11.0"]);
  assert.deepEqual(urls, ["https://registry.npmjs.org/@crimsoncowlabs%2Fel-dorado-plugin-api"]);
});

test("a package npm has never heard of has no versions: the 404 means not published", async () => {
  assert.equal(await npmVersions(NAME, stubFetch(404, { error: "Not found" }).fetch), null);
});

test("any other answer from npm fails, naming the status", async () => {
  await assert.rejects(npmVersions(NAME, stubFetch(503, {}).fetch), /503/);
});
