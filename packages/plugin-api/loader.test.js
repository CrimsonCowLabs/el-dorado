import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, describe, expect, it } from "vitest";
import { PLUGIN_API_VERSION } from "./index.js";
import { checkPluginManifest, parsePluginsConfig, planPlugins, readPluginsConfig } from "./loader.js";

describe("PLUGIN_API_VERSION", () => {
  it("is 2.12.0: 2.0.0 was the El Dorado rename (ADR-0015), a breaking change, 2.1.0 added the preview_warnings refusal (#26), 2.2.0 reportConnectionStatus (#33), 2.3.0 hosted-API writes (#39), 2.4.0 required settings (#40), 2.5.0 a Broker account's accountType (#54), 2.6.0 per-user Plugin Settings (#65), 2.7.0 onUserRemoved (#67), 2.8.0 sign-in through a plugin's own routes (#124), 2.9.0 a Broker that takes no orders (#125), 2.10.0 a report that names its User (#127), 2.11.0 orders that wait for approval (#130) and 2.12.0 a Plugin page (#146)", () => {
    expect(PLUGIN_API_VERSION).toBe("2.12.0");
  });

  it("is the version in the package manifest, so a release can't ship a constant that doesn't match (#141)", () => {
    const manifest = JSON.parse(readFileSync(new URL("./package.json", import.meta.url), "utf8"));
    expect(manifest.version).toBe(PLUGIN_API_VERSION);
  });
});

describe("parsePluginsConfig", () => {
  it("treats a missing config as no plugins", () => {
    expect(parsePluginsConfig(undefined, "eldorado.config.json")).toEqual({ plugins: [] });
  });

  it("accepts an empty plugins list", () => {
    expect(parsePluginsConfig('{ "plugins": [] }', "eldorado.config.json")).toEqual({ plugins: [] });
  });

  it("treats an object without a plugins key as no plugins", () => {
    expect(parsePluginsConfig("{}", "eldorado.config.json")).toEqual({ plugins: [] });
  });

  it("returns the listed package names in order, each enabled by default", () => {
    const text = JSON.stringify({ plugins: ["@crimsoncowlabs/el-dorado-plugin-example", "el-dorado-plugin-foo"] });
    expect(parsePluginsConfig(text, "x.json")).toEqual({
      plugins: [
        { name: "@crimsoncowlabs/el-dorado-plugin-example", enabled: true },
        { name: "el-dorado-plugin-foo", enabled: true },
      ],
    });
  });

  // ADR-0010: a plain name is enabled by default, as a listed plugin always was.
  it("accepts { name, enabled } entries alongside plain names", () => {
    const text = JSON.stringify({ plugins: ["a", { name: "b", enabled: false }, { name: "c", enabled: true }, { name: "d" }] });
    expect(parsePluginsConfig(text, "x.json")).toEqual({
      plugins: [
        { name: "a", enabled: true },
        { name: "b", enabled: false },
        { name: "c", enabled: true },
        { name: "d", enabled: true },
      ],
    });
  });

  it("throws on a malformed { name, enabled } entry", () => {
    expect(() => parsePluginsConfig('{ "plugins": [{ "enabled": false }] }', "x.json")).toThrow(
      /"plugins\[0\]\.name" must be an npm package name/
    );
    expect(() => parsePluginsConfig('{ "plugins": [{ "name": "a", "enabled": "no" }] }', "x.json")).toThrow(
      /"plugins\[0\]\.enabled" must be true or false/
    );
    expect(() => parsePluginsConfig('{ "plugins": [{ "name": "a", "enable": false }] }', "x.json")).toThrow(
      /"plugins\[0\]" has an unknown key "enable"/
    );
  });

  it("throws on a package listed twice, whatever form each entry takes", () => {
    expect(() => parsePluginsConfig('{ "plugins": ["a", { "name": "a", "enabled": false }] }', "x.json")).toThrow(
      /"a" is listed more than once/
    );
  });

  it("throws, naming the file, on JSON that doesn't parse", () => {
    expect(() => parsePluginsConfig("{ plugins: [", "/repo/eldorado.config.json")).toThrow(
      /\/repo\/eldorado\.config\.json.*not valid JSON/
    );
  });

  it("throws when the top level isn't an object", () => {
    expect(() => parsePluginsConfig("[]", "x.json")).toThrow(/x\.json.*must be a JSON object/);
  });

  it("throws when plugins isn't an array of package names", () => {
    expect(() => parsePluginsConfig('{ "plugins": "foo" }', "x.json")).toThrow(/"plugins" must be an array/);
    expect(() => parsePluginsConfig('{ "plugins": [1] }', "x.json")).toThrow(/"plugins\[0\]" must be an npm package name/);
    expect(() => parsePluginsConfig('{ "plugins": ["Not A Name"] }', "x.json")).toThrow(/npm package name/);
  });

  it("throws on a package listed twice", () => {
    expect(() => parsePluginsConfig('{ "plugins": ["a", "a"] }', "x.json")).toThrow(/"a" is listed more than once/);
  });

  // A typo like "plugin" would otherwise silently load nothing.
  it("throws on an unknown top-level key", () => {
    expect(() => parsePluginsConfig('{ "plugin": ["a"] }', "x.json")).toThrow(/unknown key "plugin"/);
  });
});

describe("readPluginsConfig", () => {
  const dir = mkdtempSync(join(tmpdir(), "eldorado-plugin-config-"));
  afterAll(() => rmSync(dir, { recursive: true, force: true }));

  it("treats a missing file as no plugins", () => {
    expect(readPluginsConfig(join(dir, "nope.json"))).toEqual({ plugins: [] });
  });

  it("reads and parses an existing file", () => {
    const file = join(dir, "eldorado.config.json");
    writeFileSync(file, JSON.stringify({ plugins: ["a"] }));
    expect(readPluginsConfig(file)).toEqual({ plugins: [{ name: "a", enabled: true }] });
  });
});

describe("checkPluginManifest", () => {
  it("accepts a plugin targeting the core's major version", () => {
    expect(checkPluginManifest("p", { eldorado: { id: "example", pluginApi: 2 } })).toEqual({ ok: true, id: "example" });
  });

  it("refuses a mismatched major with one line naming the plugin and both versions", () => {
    const result = checkPluginManifest("@acme/plugin-x", { eldorado: { id: "x", pluginApi: 3 } });
    expect(result).toEqual({
      ok: false,
      message: '[plugins] Skipping plugin "@acme/plugin-x": it targets pluginApi 3.x, but this El Dorado provides pluginApi 2.12.0',
    });
  });

  it("refuses a plugin built for pluginApi 1 with one line, since 2.0.0 renamed the package and manifest", () => {
    const result = checkPluginManifest("@acme/plugin-old", { eldorado: { id: "old", pluginApi: 1 } });
    expect(result).toEqual({
      ok: false,
      message: '[plugins] Skipping plugin "@acme/plugin-old": it targets pluginApi 1.x, but this El Dorado provides pluginApi 2.12.0',
    });
  });

  it("refuses a 1.x plugin that still declares its manifest under the old `openterminal` key", () => {
    const result = checkPluginManifest("@acme/plugin-legacy", { openterminal: { id: "old", pluginApi: 1 } });
    expect(result.ok).toBe(false);
    if (result.ok) return;
    expect(result.message).toMatch(/^\[plugins\] Skipping plugin "@acme\/plugin-legacy": it does not declare .*eldorado\.pluginApi/);
    expect(result.message).not.toContain("\n");
  });

  it("refuses a plugin with no pluginApi declaration, naming the core's version", () => {
    const result = checkPluginManifest("p", { name: "p" });
    expect(result.ok).toBe(false);
    if (result.ok) return;
    expect(result.message).toMatch(/^\[plugins\] Skipping plugin "p": /);
    expect(result.message).toMatch(/does not declare .*eldorado\.pluginApi/);
    expect(result.message).toContain("pluginApi 2.12.0");
    expect(result.message).not.toContain("\n");
  });

  it("refuses a pluginApi that isn't a whole major version number", () => {
    for (const pluginApi of ["2", 2.5, -1, null]) {
      const result = checkPluginManifest("p", { eldorado: { id: "x", pluginApi } });
      expect(result.ok).toBe(false);
    }
  });

  it("refuses a missing or unusable id, since it becomes the route prefix", () => {
    expect(checkPluginManifest("p", { eldorado: { pluginApi: 2 } }).ok).toBe(false);
    expect(checkPluginManifest("p", { eldorado: { id: "../x", pluginApi: 2 } }).ok).toBe(false);
    expect(checkPluginManifest("p", { eldorado: { id: "Has Caps", pluginApi: 2 } }).ok).toBe(false);
  });
});

describe("planPlugins", () => {
  const packages = {
    good: { name: "good", description: "A good plugin.", eldorado: { id: "good", pluginApi: 2 }, exports: { "./server": "./s.js", "./web": "./w.js" } },
    webOnly: { name: "webOnly", eldorado: { id: "web-only", pluginApi: 2 }, exports: { "./web": "./w.js" } },
    future: { name: "future", eldorado: { id: "future", pluginApi: 3 }, exports: { "./server": "./s.js" } },
    sameId: { name: "sameId", eldorado: { id: "good", pluginApi: 2 }, exports: { "./server": "./s.js" } },
  };
  /** @param {string} name */
  const read = (name) => /** @type {Record<string, unknown>} */ (packages)[name] ?? null;

  it("accepts compatible plugins in config order, noting which entries each has and their package description", () => {
    expect(planPlugins(["good", "webOnly"], read)).toEqual({
      accepted: [
        { name: "good", id: "good", description: "A good plugin.", hasServer: true, hasWeb: true },
        { name: "webOnly", id: "web-only", description: "", hasServer: false, hasWeb: true },
      ],
      skipped: [],
    });
  });

  it("takes a description that isn't a string as none", () => {
    const odd = { name: "odd", description: 42, eldorado: { id: "odd", pluginApi: 2 } };
    expect(planPlugins(["odd"], () => odd).accepted[0].description).toBe("");
  });

  it("takes its package homepage as its docs link only when it is an https: URL (#41)", () => {
    /** @param {unknown} homepage */
    const homepageOf = (homepage) => planPlugins(["p"], () => ({ name: "p", homepage, eldorado: { id: "p", pluginApi: 2 } })).accepted[0];
    expect(homepageOf("https://example.com/docs").homepage).toBe("https://example.com/docs");
    expect(homepageOf("  https://example.com/docs  ").homepage).toBe("https://example.com/docs");
    for (const odd of [undefined, 42, "", "http://example.com", "javascript:alert(1)", "not a url", "https://"]) {
      expect(homepageOf(odd)).not.toHaveProperty("homepage");
    }
  });

  it("skips a mismatched plugin with one line and keeps the rest", () => {
    const plan = planPlugins(["future", "good"], read);
    expect(plan.accepted.map((p) => p.name)).toEqual(["good"]);
    expect(plan.skipped).toEqual([
      { name: "future", message: '[plugins] Skipping plugin "future": it targets pluginApi 3.x, but this El Dorado provides pluginApi 2.12.0' },
    ]);
  });

  it("skips a package that isn't installed", () => {
    const plan = planPlugins(["missing"], read);
    expect(plan.accepted).toEqual([]);
    expect(plan.skipped[0].message).toMatch(/^\[plugins\] Skipping plugin "missing": .*not installed/);
  });

  it("skips a second plugin claiming an id that's already taken", () => {
    const plan = planPlugins(["good", "sameId"], read);
    expect(plan.accepted.map((p) => p.name)).toEqual(["good"]);
    expect(plan.skipped[0].message).toMatch(/"sameId": its id "good" is already used by "good"/);
  });
});
