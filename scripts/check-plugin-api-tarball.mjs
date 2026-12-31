// @ts-check
// Checks the tarball npm would publish for the Plugin API package (ADR-0008, ADR-0015, #141),
// and publishes nothing: it runs `npm pack`, checks that the tarball holds exactly the intended
// files, installs it into a throwaway plugin outside this repo, and typechecks that plugin
// against it. Part of the README's local gate, and a step in release-plugin-api.yml. Needs no
// network: the throwaway plugin borrows this repo's TypeScript and @types/react.
//
// Usage: node scripts/check-plugin-api-tarball.mjs

import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const repoRoot = join(dirname(fileURLToPath(import.meta.url)), "..");

/** Everything the tarball holds, sorted. A new entry point is added here and to the package's `files`. */
const INTENDED_FILES = ["LICENSE", "README.md", "index.d.ts", "index.js", "loader.d.ts", "loader.js", "package.json", "testing.d.ts", "testing.js"];

/**
 * @typedef {{ name: string; version: string; tarball: string; files: string[] }} PackedPackage
 */

/**
 * Runs a command and returns its stdout. A failure throws `failure` with the command's output.
 *
 * @param {string} command
 * @param {string[]} args
 * @param {string} cwd
 * @param {string} failure
 */
function run(command, args, cwd, failure) {
  const { status, stdout, stderr, error } = spawnSync(command, args, { cwd, encoding: "utf8" });
  if (error) throw new Error(`${failure}: ${error.message}`);
  if (status !== 0) throw new Error(`${failure}:\n${stdout}${stderr}`);
  return stdout;
}

/**
 * @param {string} packageDir
 * @param {string} destination the folder the tarball is written to
 * @returns {PackedPackage}
 */
function pack(packageDir, destination) {
  const out = run("npm", ["pack", "--json", "--pack-destination", destination], packageDir, "npm pack failed");
  const [{ name, version, filename, files }] = JSON.parse(out);
  const paths = files.map((/** @type {{ path: string }} */ file) => file.path).sort();
  return { name, version, tarball: join(destination, filename), files: paths };
}

/** @param {PackedPackage} packed */
function checkFiles({ name, files }) {
  const extra = files.filter((file) => !INTENDED_FILES.includes(file));
  const missing = INTENDED_FILES.filter((file) => !files.includes(file));
  const problems = [
    ...(extra.length > 0 ? [`shouldn't hold ${extra.join(", ")}`] : []),
    ...(missing.length > 0 ? [`is missing ${missing.join(", ")}`] : []),
  ];
  if (problems.length > 0) throw new Error(`The ${name} tarball ${problems.join(" and ")}`);
}

/**
 * The throwaway plugin, by file name: declared as the package's README says, with a server entry,
 * a web entry, and a use of each thing the package exports at runtime.
 *
 * @param {PackedPackage} packed
 * @returns {Record<string, string>}
 */
function throwawayPlugin({ name, version, tarball }) {
  const major = Number(version.split(".")[0]);
  return {
    "package.json": JSON.stringify({
      name: "el-dorado-plugin-throwaway",
      version: "0.0.0",
      private: true,
      type: "module",
      eldorado: { id: "throwaway", pluginApi: major },
      exports: { "./server": "./server.ts", "./web": "./web.ts" },
      peerDependencies: { [name]: `^${major}.0.0` },
      devDependencies: { [name]: `file:${tarball}` },
    }),
    // No skipLibCheck, so the package's own declarations are checked too.
    "tsconfig.json": JSON.stringify({
      compilerOptions: {
        target: "ES2022",
        lib: ["dom", "esnext"],
        module: "NodeNext",
        moduleResolution: "NodeNext",
        strict: true,
        noEmit: true,
        types: [],
      },
      include: ["*.ts"],
    }),
    "server.ts": `
import type { ServerPluginEntry } from "${name}";
const register: ServerPluginEntry = (api) => {
  api.registerSetting({ key: "greeting", label: "Greeting", type: "text", default: "hello" });
  api.registerRouter((_req, res) => res.json({ greeting: api.getSetting("greeting") }));
  api.registerMarketDataSource({
    quotes: async (symbols) => symbols.map((symbol) => ({ symbol, price: 1 })),
    optionChains: async () => null,
  });
};
export default register;
`,
    "web.ts": `
import type { WebPluginEntry } from "${name}";
const register: WebPluginEntry = (api) => {
  api.registerWidget({
    type: "throwaway",
    title: "Throwaway",
    menuLabel: "THROWAWAY",
    component: ({ widget }) => widget.id,
    symbolAware: false,
    defaultSize: { w: 4, h: 8 },
  });
};
export default register;
`,
    // The fake ServerPluginApi a plugin's tests use (#152) is a ServerPluginApi.
    "server.test.ts": `
import { cleanupFakeServerPluginApis, fakeServerPluginApi } from "${name}/testing";
import type { ServerPluginApi } from "${name}";
import register from "./server.js";
const fake = fakeServerPluginApi({ pluginId: "throwaway", settings: { greeting: "hi" } });
const api: ServerPluginApi = fake.api;
void register(api);
export const greeting: string | undefined = api.getSetting("greeting");
export const actingUser: number | undefined = fake.runAs(2, () => api.actingUserId());
fake.cleanup();
cleanupFakeServerPluginApis();
`,
    // The version's literal type must be the manifest's version.
    "versions.ts": `
import { PLUGIN_API_MAJOR, PLUGIN_API_VERSION } from "${name}";
import { checkPluginManifest } from "${name}/loader";
export const version: "${version}" = PLUGIN_API_VERSION;
export const accepted: boolean = checkPluginManifest("x", { eldorado: { id: "x", pluginApi: PLUGIN_API_MAJOR } }).ok;
`,
  };
}

/**
 * @param {PackedPackage} packed
 * @param {string} pluginDir
 */
function typecheckThrowawayPlugin(packed, pluginDir) {
  mkdirSync(pluginDir);
  for (const [file, text] of Object.entries(throwawayPlugin(packed))) writeFileSync(join(pluginDir, file), text);
  run("npm", ["install", "--offline", "--no-audit", "--no-fund"], pluginDir, `A plugin can't install the ${packed.name} tarball`);

  // Both are the web app's dev dependencies, wherever npm put them.
  const require = createRequire(join(repoRoot, "web", "package.json"));
  mkdirSync(join(pluginDir, "node_modules", "@types"), { recursive: true });
  symlinkSync(dirname(require.resolve("@types/react/package.json")), join(pluginDir, "node_modules", "@types", "react"), "junction");
  const tsc = require.resolve("typescript/bin/tsc");
  run(process.execPath, [tsc, "-p", "."], pluginDir, `A plugin doesn't typecheck against the ${packed.name} tarball`);
}

/**
 * Packs the Plugin API package in `packageDir` and throws unless the tarball holds exactly the
 * intended files and a plugin that installs it typechecks. Leaves nothing behind.
 *
 * @param {string} packageDir
 * @returns {{ name: string; version: string; files: string[] }} what the tarball holds
 */
export function checkPluginApiTarball(packageDir) {
  const workDir = mkdtempSync(join(tmpdir(), "plugin-api-tarball-"));
  try {
    const packed = pack(packageDir, workDir);
    checkFiles(packed);
    typecheckThrowawayPlugin(packed, join(workDir, "plugin"));
    return { name: packed.name, version: packed.version, files: packed.files };
  } finally {
    rmSync(workDir, { recursive: true, force: true });
  }
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  try {
    const { name, version, files } = checkPluginApiTarball(join(repoRoot, "packages", "plugin-api"));
    console.log(`[plugin-api] ${name}@${version} is ready to publish: ${files.join(", ")}`);
  } catch (err) {
    console.error(`[plugin-api] ${err instanceof Error ? err.message : String(err)}`);
    process.exit(1);
  }
}
