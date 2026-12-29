// @ts-check
// Checks each runtime file this package publishes against its hand-written declarations (#156):
// index.js against index.d.ts, loader.js against loader.d.ts, testing.js against testing.d.ts.
// A Plugin's or the core's imports load the .d.ts, so `tsc` alone never compares the two halves:
// it checks each .js only against its own JSDoc. This fails when the halves disagree on which
// values they export, or on the type of one: a constant's value, a list's members (so each list
// constant's JSDoc keeps its literal members, with `@satisfies` rather than `@type`), or a
// function's parameters or return type. Not published; the package's `typecheck` script runs it
// after `tsc`.
//
// Usage: node check-declarations.js

import { readFileSync } from "node:fs";
import { dirname, join, relative } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import ts from "typescript";

/**
 * The program `tsc -p` builds from `packageDir`'s tsconfig, with `replacements`
 * (file name to text) read in place of the files on disk.
 *
 * @param {string} packageDir
 * @param {Record<string, string>} [replacements]
 */
export function typecheckProgram(packageDir, replacements = {}) {
  const config = ts.getParsedCommandLineOfConfigFile(join(packageDir, "tsconfig.json"), {}, {
    ...ts.sys,
    onUnRecoverableConfigFileDiagnostic: (diagnostic) => {
      throw new Error(ts.flattenDiagnosticMessageText(diagnostic.messageText, "\n"));
    },
  });
  if (!config) throw new Error(`${join(packageDir, "tsconfig.json")} could not be read`);
  if (config.errors.length > 0) throw new Error(ts.formatDiagnostics(config.errors, ts.createCompilerHost(config.options)));
  const host = ts.createCompilerHost(config.options);
  const readFile = host.readFile;
  host.readFile = (fileName) => {
    const name = relative(packageDir, fileName);
    return name in replacements ? replacements[name] : readFile(fileName);
  };
  return ts.createProgram({ rootNames: config.fileNames, options: config.options, host });
}

/**
 * Each way the published `.js` files in `program` disagree with the `.d.ts` of their name,
 * as one line apiece; none when they agree.
 *
 * @param {ts.Program} program
 * @param {string} packageDir
 * @returns {string[]}
 */
export function declarationDrift(program, packageDir) {
  const checker = program.getTypeChecker();
  /** @type {string[]} */
  const files = JSON.parse(readFileSync(join(packageDir, "package.json"), "utf8")).files;
  /** @type {string[]} */
  const drift = [];
  for (const runtimeName of files.filter((file) => file.endsWith(".js"))) {
    const declaredName = runtimeName.replace(/\.js$/, ".d.ts");
    if (!files.includes(declaredName)) continue;
    const runtime = valueExports(program, checker, join(packageDir, runtimeName));
    const declared = valueExports(program, checker, join(packageDir, declaredName));
    for (const name of [...new Set([...runtime.exports.keys(), ...declared.exports.keys()])].sort()) {
      const runtimeType = runtime.exports.get(name);
      const declaredType = declared.exports.get(name);
      if (!declaredType) {
        drift.push(`${runtimeName} exports ${name}, but ${declaredName} doesn't declare it`);
      } else if (!runtimeType) {
        drift.push(`${declaredName} declares ${name}, but ${runtimeName} doesn't export it`);
      } else {
        const disagreement = disagree(checker, runtimeType, declaredType, declaredName);
        if (disagreement !== undefined) {
          const shown = `${runtimeName} exports ${name} as ${typeText(checker, runtimeType, runtime.file)}, but ${declaredName} declares it ${typeText(checker, declaredType, declared.file)}`;
          drift.push(disagreement === "" ? shown : `${shown}: ${disagreement}`);
        }
      }
    }
  }
  return drift;
}

/**
 * The types of the values (not the types) the module at `path` exports, by name.
 *
 * @param {ts.Program} program
 * @param {ts.TypeChecker} checker
 * @param {string} path
 */
function valueExports(program, checker, path) {
  const file = program.getSourceFile(path);
  if (!file) throw new Error(`${path} is not in the typecheck program`);
  const module = checker.getSymbolAtLocation(file);
  if (!module) throw new Error(`${path} is not a module`);
  /** @type {Map<string, ts.Type>} */
  const exports = new Map();
  for (const symbol of checker.getExportsOfModule(module)) {
    const target = symbol.flags & ts.SymbolFlags.Alias ? checker.getAliasedSymbol(symbol) : symbol;
    if (target.flags & ts.SymbolFlags.Value) exports.set(symbol.name, checker.getTypeOfSymbol(target));
  }
  return { file, exports };
}

/**
 * Undefined when a runtime export's type and its declared type agree; otherwise why they don't,
 * or "" when showing both types says it. Most must each be assignable to the other, so a function
 * must take and return what is declared, no more and no less. A list must be assignable to its
 * declared type and hold every member of the declared element type, so `readonly ["a", "b"]`
 * agrees with `readonly ("a" | "b")[]` but not with `readonly ("a" | "b" | "c")[]`.
 *
 * @param {ts.TypeChecker} checker
 * @param {ts.Type} runtime
 * @param {ts.Type} declared
 * @param {string} declaredName
 * @returns {string | undefined}
 */
function disagree(checker, runtime, declared, declaredName) {
  const runtimeElements = listElements(checker, runtime);
  const declaredElements = listElements(checker, declared);
  if (!runtimeElements || !declaredElements) {
    return checker.isTypeAssignableTo(runtime, declared) && checker.isTypeAssignableTo(declared, runtime) ? undefined : "";
  }
  const members = (/** @type {readonly ts.Type[]} */ types) => types.flatMap((type) => (type.isUnion() ? type.types : [type]));
  const lacks = members(declaredElements).filter((member) => !runtimeElements.some((element) => checker.isTypeAssignableTo(member, element)));
  const extra = members(runtimeElements).filter((member) => !declaredElements.some((element) => checker.isTypeAssignableTo(member, element)));
  const reasons = [
    ...(lacks.length > 0 ? [`it lacks ${lacks.map((type) => checker.typeToString(type)).join(", ")}`] : []),
    ...(extra.length > 0 ? [`it has ${extra.map((type) => checker.typeToString(type)).join(", ")}, which ${declaredName} doesn't`] : []),
  ];
  if (reasons.length > 0) return reasons.join("; ");
  return checker.isTypeAssignableTo(runtime, declared) ? undefined : "";
}

/**
 * The element types of an array or tuple type; undefined for any other type.
 *
 * @param {ts.TypeChecker} checker
 * @param {ts.Type} type
 */
function listElements(checker, type) {
  if (!checker.isArrayType(type) && !checker.isTupleType(type)) return undefined;
  return checker.getTypeArguments(/** @type {ts.TypeReference} */ (type));
}

/**
 * @param {ts.TypeChecker} checker
 * @param {ts.Type} type
 * @param {ts.SourceFile} file the file whose names the type is written in
 */
function typeText(checker, type, file) {
  return checker.typeToString(type, file, ts.TypeFormatFlags.NoTruncation);
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const packageDir = dirname(fileURLToPath(import.meta.url));
  const drift = declarationDrift(typecheckProgram(packageDir), packageDir);
  for (const line of drift) console.error(`check-declarations: ${line}`);
  if (drift.length > 0) process.exitCode = 1;
}
