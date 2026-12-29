import { copyFileSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { dirname, join, relative } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

const here = dirname(fileURLToPath(import.meta.url));
const ts = createRequire(join(here, "package.json"))("typescript");

/** @param {string} packageDir */
const readManifest = (packageDir) => JSON.parse(readFileSync(join(packageDir, "package.json"), "utf8"));

/** The `.js` files this package publishes. */
const publishedJs = readManifest(here).files.filter((/** @type {string} */ file) => file.endsWith(".js"));

/**
 * The program `tsc -p` builds from `packageDir`'s tsconfig, with `replacements`
 * (file name to text) read in place of the files on disk.
 *
 * @param {string} packageDir
 * @param {Record<string, string>} [replacements]
 */
function typecheckProgram(packageDir, replacements = {}) {
  const config = ts.getParsedCommandLineOfConfigFile(join(packageDir, "tsconfig.json"), {}, {
    ...ts.sys,
    onUnRecoverableConfigFileDiagnostic: (/** @type {unknown} */ diagnostic) => {
      throw new Error(ts.flattenDiagnosticMessageText(/** @type {any} */ (diagnostic).messageText, "\n"));
    },
  });
  if (config.errors.length > 0) throw new Error(ts.formatDiagnostics(config.errors, ts.createCompilerHost(config.options)));
  const host = ts.createCompilerHost(config.options);
  const readFile = host.readFile;
  host.readFile = (/** @type {string} */ fileName) => {
    const name = relative(packageDir, fileName);
    return name in replacements ? replacements[name] : readFile(fileName);
  };
  return ts.createProgram({ rootNames: config.fileNames, options: config.options, host });
}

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
