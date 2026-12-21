import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { generateWebPlugins, pluginsConfigPath } from "./generate-plugin-entries.mjs";

// The generator is the web half of the plugin loader: at build time it reads the plugins
// config, refuses incompatible plugins (so their code never enters the bundle) and writes
// the module that imports every accepted plugin's web entry.
let dir: string;

function installPackage(name: string, pkg: Record<string, unknown>) {
  const pkgDir = join(dir, "node_modules", name);
  mkdirSync(pkgDir, { recursive: true });
  writeFileSync(join(pkgDir, "package.json"), JSON.stringify({ name, ...pkg }));
}

function run(config: unknown) {
  const configPath = join(dir, "eldorado.config.json");
  if (config !== undefined) writeFileSync(configPath, typeof config === "string" ? config : JSON.stringify(config));
  const log = vi.fn<(line: string) => void>();
  const result = generateWebPlugins({ configPath, outDir: join(dir, "generated"), fromDir: dir, log });
  const generated = readFileSync(join(dir, "generated", "webPlugins.ts"), "utf8");
  const transpile = JSON.parse(readFileSync(join(dir, "generated", "webPlugins.json"), "utf8")).transpilePackages;
  return { result, log, module: generated, transpile };
}

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "eldorado-webplugins-"));
});
afterEach(() => rmSync(dir, { recursive: true, force: true }));

describe("generateWebPlugins", () => {
  it("with no config file, writes a module that lists no plugins and imports nothing", () => {
    const { module, log, transpile } = run(undefined);
    expect(module).toContain("export const webPlugins: GeneratedWebPlugin[] = [];");
    expect(module).not.toMatch(/^import (?!type)/m);
    expect(transpile).toEqual([]);
    expect(log).not.toHaveBeenCalled();
  });

  it("with an empty plugins list, writes the same empty module", () => {
    const empty = run(undefined).module;
    expect(run({ plugins: [] }).module).toBe(empty);
  });

  it("imports each compatible plugin's web entry, in config order", () => {
    installPackage("@acme/one", { eldorado: { id: "one", pluginApi: 2 }, exports: { "./web": "./web.js" } });
    installPackage("two", { eldorado: { id: "two", pluginApi: 2 }, exports: { "./web": "./web.js", "./server": "./s.js" } });
    const { module, log, transpile } = run({ plugins: ["@acme/one", "two"] });

    expect(module).toContain('import entry0 from "@acme/one/web";');
    expect(module).toContain('import entry1 from "two/web";');
    expect(module).toContain('{ name: "@acme/one", id: "one", entry: entry0 },');
    expect(module).toContain('{ name: "two", id: "two", entry: entry1 },');
    expect(transpile).toEqual(["@acme/one", "two"]);
    expect(log).not.toHaveBeenCalled();
  });

  // `next build` type-checks this module, and a published plugin may ship plain JavaScript, whose
  // import is an error (TS7016) without declarations. The loader checks each entry when it runs.
  it("doesn't let a web entry without type declarations fail the build's type check (#144)", () => {
    installPackage("@acme/js", { eldorado: { id: "js", pluginApi: 2 }, exports: { "./web": "./web.js" } });
    const { module } = run({ plugins: ["@acme/js"] });

    expect(module).toMatch(/^\/\/ @ts-ignore.*\nimport entry0 from "@acme\/js\/web";$/m);
  });

  // ADR-0010: switching a plugin on or off happens at runtime, so one that starts off is
  // still compiled in, ready to be switched on without a rebuild.
  it("compiles in a plugin whose config entry starts it switched off", () => {
    installPackage("off", { eldorado: { id: "off", pluginApi: 2 }, exports: { "./web": "./web.js" } });
    const { module, log } = run({ plugins: [{ name: "off", enabled: false }] });

    expect(module).toContain('import entry0 from "off/web";');
    expect(module).toContain('{ name: "off", id: "off", entry: entry0 },');
    expect(log).not.toHaveBeenCalled();
  });

  it("skips a plugin built for pluginApi 1 with one log line, leaving it out of the bundle", () => {
    installPackage("legacy", { eldorado: { id: "legacy", pluginApi: 1 }, exports: { "./web": "./web.js" } });
    installPackage("ok", { eldorado: { id: "ok", pluginApi: 2 }, exports: { "./web": "./web.js" } });
    const { module, log } = run({ plugins: ["legacy", "ok"] });

    expect(log).toHaveBeenCalledTimes(1);
    expect(log).toHaveBeenCalledWith('[plugins] Skipping plugin "legacy": it targets pluginApi 1.x, but this El Dorado provides pluginApi 2.11.0');
    expect(module).not.toContain("legacy");
    expect(module).toContain('"ok/web"');
  });

  it("skips a plugin that doesn't declare its pluginApi major", () => {
    installPackage("undeclared", { exports: { "./web": "./web.js" } });
    const { module, log } = run({ plugins: ["undeclared"] });
    expect(log).toHaveBeenCalledTimes(1);
    expect(module).not.toContain("undeclared/web");
  });

  it("imports nothing for a server-only plugin", () => {
    installPackage("serveronly", { eldorado: { id: "serveronly", pluginApi: 2 }, exports: { "./server": "./s.js" } });
    const { module, log } = run({ plugins: ["serveronly"] });
    expect(module).not.toContain("serveronly");
    expect(log).not.toHaveBeenCalled();
  });

  it("throws on a malformed config so the build stops loudly", () => {
    expect(() => run("{ not json")).toThrow(/eldorado\.config\.json is not valid JSON/);
  });

  // Rewriting an identical file would make `next dev` see a change and reload for nothing.
  it("doesn't rewrite the module when nothing changed", () => {
    expect(run({ plugins: [] }).result.changed).toBe(true);
    expect(run({ plugins: [] }).result.changed).toBe(false);
  });
});

describe("pluginsConfigPath", () => {
  const repoConfig = resolve(dirname(fileURLToPath(import.meta.url)), "..", "..", "eldorado.config.json");

  it("defaults to the repo-root eldorado.config.json when ELDORADO_CONFIG is unset or empty", () => {
    expect(pluginsConfigPath({})).toBe(repoConfig);
    expect(pluginsConfigPath({ ELDORADO_CONFIG: "" })).toBe(repoConfig);
  });

  it("uses a set ELDORADO_CONFIG", () => {
    expect(pluginsConfigPath({ ELDORADO_CONFIG: "/etc/eldorado.json" })).toBe("/etc/eldorado.json");
  });

  // ADR-0015: a clean break to El Dorado names, with no fallback to the old ones.
  it("ignores the old OPENTERMINAL_CONFIG", () => {
    expect(pluginsConfigPath({ OPENTERMINAL_CONFIG: "/etc/openterminal.json" })).toBe(repoConfig);
  });
});
