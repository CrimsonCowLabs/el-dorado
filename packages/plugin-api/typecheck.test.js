import { copyFileSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { dirname, join, relative } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { declarationDrift, typecheckProgram } from "./check-declarations.js";

const here = dirname(fileURLToPath(import.meta.url));
const ts = createRequire(join(here, "package.json"))("typescript");

/** @param {string} packageDir */
const readManifest = (packageDir) => JSON.parse(readFileSync(join(packageDir, "package.json"), "utf8"));

/** The `.js` files this package publishes. */
const publishedJs = readManifest(here).files.filter((/** @type {string} */ file) => file.endsWith(".js"));

/**
 * The `.js` files `packageDir` publishes (its manifest's `files`) that its typecheck leaves out.
 * A `.js` beside a `.d.ts` of its name drops out of the tsconfig's `include`, so each must be named.
 *
 * @param {string} packageDir
 */
function publishedJsLeftOutOfTypecheck(packageDir) {
  const { files } = readManifest(packageDir);
  const checked = new Set(typecheckProgram(packageDir).getSourceFiles().map((/** @type {{ fileName: string }} */ file) => relative(packageDir, file.fileName)));
  return files.filter((/** @type {string} */ file) => file.endsWith(".js") && !checked.has(file));
}

describe("the package's typecheck (#155)", () => {
  it("checks every .js file the package publishes", () => {
    const { files } = readManifest(here);
    // The manifest names each file; a glob would hide a file from this guard.
    for (const file of files) expect(file).toMatch(/^[\w.-]+$/);
    expect(publishedJs).toEqual(expect.arrayContaining(["index.js", "loader.js", "testing.js"]));
    expect(publishedJsLeftOutOfTypecheck(here)).toEqual([]);
  }, 30_000);

  it("has no type errors", () => {
    const diagnostics = ts.getPreEmitDiagnostics(typecheckProgram(here));
    expect(ts.formatDiagnostics(diagnostics, { getCanonicalFileName: (/** @type {string} */ f) => f, getCurrentDirectory: () => here, getNewLine: () => "\n" })).toBe("");
  }, 30_000);

  it.each(publishedJs)("fails for a type error put into %s", (file) => {
    const source = readFileSync(join(here, file), "utf8");
    const broken = `${source}\n/** @type {number} */\nexport const deliberateTypeError = "not a number";\n`;
    const diagnostics = ts.getPreEmitDiagnostics(typecheckProgram(here, { [file]: broken }));
    expect(diagnostics.map((/** @type {any} */ d) => [d.file && relative(here, d.file.fileName), ts.flattenDiagnosticMessageText(d.messageText, "\n")])).toEqual([
      [file, "Type 'string' is not assignable to type 'number'."],
    ]);
  }, 30_000);

  it("guards against a new published foo.js beside foo.d.ts that the tsconfig doesn't name", () => {
    const dir = mkdtempSync(join(tmpdir(), "el-dorado-plugin-api-typecheck-guard-"));
    try {
      for (const file of ["tsconfig.json", ...readManifest(here).files]) copyFileSync(join(here, file), join(dir, file));
      const manifest = readManifest(here);
      writeFileSync(join(dir, "package.json"), JSON.stringify({ ...manifest, files: [...manifest.files, "foo.js", "foo.d.ts"] }));
      writeFileSync(join(dir, "foo.js"), "// @ts-check\nexport const foo = 1;\n");
      writeFileSync(join(dir, "foo.d.ts"), "export declare const foo: number;\n");
      expect(publishedJsLeftOutOfTypecheck(dir)).toEqual(["foo.js"]);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  }, 30_000);
});

describe("each runtime file against its declarations (#156)", () => {
  /** What the check finds with `replacements` (file name to text) read in place of the files on disk. */
  const driftWith = (/** @type {Record<string, string>} */ replacements = {}) => declarationDrift(typecheckProgram(here, replacements), here);

  /** `file` with `from` replaced by `to`, failing if `from` isn't in it. */
  const edited = (/** @type {string} */ file, /** @type {string} */ from, /** @type {string} */ to) => {
    const source = readFileSync(join(here, file), "utf8");
    expect(source).toContain(from);
    return { [file]: source.replace(from, to) };
  };

  it("finds no drift today", () => {
    expect(driftWith()).toEqual([]);
  }, 30_000);

  it("fails when a constant's value differs between index.js and index.d.ts", () => {
    expect(driftWith(edited("index.js", 'PLUGIN_API_VERSION = "2.12.0"', 'PLUGIN_API_VERSION = "2.13.0"'))).toEqual([
      'index.js exports PLUGIN_API_VERSION as "2.13.0", but index.d.ts declares it "2.12.0"',
    ]);
    expect(driftWith(edited("index.d.ts", 'PLUGIN_API_VERSION: "2.12.0"', 'PLUGIN_API_VERSION: "2.13.0"'))).toEqual([
      'index.js exports PLUGIN_API_VERSION as "2.12.0", but index.d.ts declares it "2.13.0"',
    ]);
  }, 30_000);

  it("fails when a list constant's members differ from its declared element type", () => {
    expect(driftWith(edited("index.js", '["quotes", "priceBars", "optionChains"]', '["quotes", "priceBars"]'))).toEqual([
      'index.js exports MARKET_DATA_KINDS as readonly ["quotes", "priceBars"], but index.d.ts declares it readonly MarketDataKind[]: it lacks "optionChains"',
    ]);
    expect(driftWith(edited("index.d.ts", 'MarketDataKind = "quotes" | "priceBars" | "optionChains";', 'MarketDataKind = "quotes" | "priceBars" | "optionChains" | "news";'))).toEqual([
      'index.js exports MARKET_DATA_KINDS as readonly ["quotes", "priceBars", "optionChains"], but index.d.ts declares it readonly MarketDataKind[]: it lacks "news"',
    ]);
  }, 30_000);

  it("fails when a loader.js function's signature differs from loader.d.ts", () => {
    // A parameter the runtime takes wider than declared.
    expect(driftWith(edited("loader.js", "@param {readonly string[]} names", "@param {readonly unknown[]} names"))).toEqual([
      "loader.js exports planPlugins as (names: readonly unknown[], readPackageJson: (name: string) => unknown) => PluginPlan, but loader.d.ts declares it (names: readonly string[], readPackageJson: (name: string) => unknown) => PluginPlan",
    ]);
    // A return type that differs.
    expect(driftWith(edited("loader.d.ts", "readPluginsConfig(path: string): PluginsConfig;", "readPluginsConfig(path: string): PluginsConfig | undefined;"))).toEqual([
      "loader.js exports readPluginsConfig as (path: string) => PluginsConfig, but loader.d.ts declares it (path: string) => PluginsConfig | undefined",
    ]);
    // A parameter the declaration has and the runtime doesn't.
    expect(driftWith(edited("loader.d.ts", "readPluginsConfig(path: string)", "readPluginsConfig(path: string, source: string)"))).toEqual([
      "loader.js exports readPluginsConfig as (path: string) => PluginsConfig, but loader.d.ts declares it (path: string, source: string) => PluginsConfig: it takes 1 parameter, but loader.d.ts declares 2 parameters",
    ]);
  }, 30_000);

  it("fails on a signature difference that assignability alone lets through", () => {
    // An extra optional parameter on one side.
    expect(driftWith(edited("loader.d.ts", "readPluginsConfig(path: string)", "readPluginsConfig(path: string, source?: string)"))).toEqual([
      "loader.js exports readPluginsConfig as (path: string) => PluginsConfig, but loader.d.ts declares it (path: string, source?: string) => PluginsConfig: it takes 1 parameter, but loader.d.ts declares 2 parameters",
    ]);
    // `any` on one side.
    expect(driftWith(edited("loader.js", "@param {readonly string[]} names", "@param {any} names"))).toEqual([
      "loader.js exports planPlugins as (names: any, readPackageJson: (name: string) => unknown) => PluginPlan, but loader.d.ts declares it (names: readonly string[], readPackageJson: (name: string) => unknown) => PluginPlan: only one side types its parameter names as any",
    ]);
    expect(driftWith(edited("loader.d.ts", "readInstalledPackageJson(name: string, fromDir: string): unknown;", "readInstalledPackageJson(name: string, fromDir: string): any;"))).toEqual([
      "loader.js exports readInstalledPackageJson as (name: string, fromDir: string) => unknown, but loader.d.ts declares it (name: string, fromDir: string) => any: only one side types its return type as any",
    ]);
  }, 30_000);

  it("fails when a list constant repeats a member", () => {
    expect(driftWith(edited("index.js", '["day", "gtc"]', '["day", "gtc", "day"]'))).toEqual([
      'index.js exports BROKER_TIME_IN_FORCE as readonly ["day", "gtc", "day"], but index.d.ts declares it readonly BrokerTimeInForce[]: it lists "day" more than once',
    ]);
  }, 30_000);

  it("fails when an export is in only one half of a pair", () => {
    expect(
      driftWith({
        ...edited("loader.js", "export function isHttpsUrl(", "export function isHttpUrl("),
        ...edited("index.d.ts", "export declare const BROKER_MAX_LEGS: 4;", "export declare const BROKER_MAX_LEGS: 4;\nexport declare const BROKER_MAX_ORDERS: 10;"),
      })
    ).toEqual([
      "index.d.ts declares BROKER_MAX_ORDERS, but index.js doesn't export it",
      "loader.js exports isHttpUrl, but loader.d.ts doesn't declare it",
      "loader.d.ts declares isHttpsUrl, but loader.js doesn't export it",
    ]);
  }, 30_000);

  it("checks testing.js against testing.d.ts too", () => {
    expect(driftWith(edited("testing.js", "export function cleanupFakeServerPluginApis()", "export function cleanupFakeServerPluginApis(/** @type {string} */ only)"))).toEqual([
      "testing.js exports cleanupFakeServerPluginApis as (only: string) => void, but testing.d.ts declares it () => void: it takes 1 parameter, but testing.d.ts declares 0 parameters",
    ]);
  }, 30_000);

  it("is part of the package's typecheck script", () => {
    expect(readManifest(here).scripts.typecheck).toMatch(/^tsc --noEmit -p \. && node check-declarations\.js\b/);
  });
});
