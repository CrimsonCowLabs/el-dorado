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
    return Object.hasOwn(replacements, name) ? replacements[name] : readFile(fileName);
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
          drift.push(disagreement.length > 0 ? `${shown}: ${disagreement.join("; ")}` : shown);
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
 * Undefined when a runtime export's type and its declared type agree; otherwise the reasons they
 * don't, which may be none beyond the two types themselves. Most must each be assignable to the
 * other, and a function must also take as many parameters as declared, with `any` for a parameter
 * or its return type on both sides or neither (`any` is assignable both ways, so it would hide a
 * difference). A list must be assignable to its declared type, hold every member of the declared
 * element type, and hold each only once, so `readonly ["a", "b"]` agrees with
 * `readonly ("a" | "b")[]` but not with `readonly ("a" | "b" | "c")[]`.
 *
 * @param {ts.TypeChecker} checker
 * @param {ts.Type} runtime
 * @param {ts.Type} declared
 * @param {string} declaredName
 * @returns {string[] | undefined}
 */
function disagree(checker, runtime, declared, declaredName) {
  const runtimeElements = listElements(checker, runtime);
  const declaredElements = listElements(checker, declared);
  if (!runtimeElements || !declaredElements) {
    const reasons = signatureDifferences(checker, runtime, declared, declaredName);
    const assignable = checker.isTypeAssignableTo(runtime, declared) && checker.isTypeAssignableTo(declared, runtime);
    return assignable && reasons.length === 0 ? undefined : reasons;
  }
  const unionMembers = (/** @type {readonly ts.Type[]} */ types) => types.flatMap((type) => (type.isUnion() ? type.types : [type]));
  const lacks = unionMembers(declaredElements).filter((member) => !runtimeElements.some((element) => checker.isTypeAssignableTo(member, element)));
  const extra = unionMembers(runtimeElements).filter((member) => !declaredElements.some((element) => checker.isTypeAssignableTo(member, element)));
  const shown = runtimeElements.map((element) => checker.typeToString(element));
  const repeated = [...new Set(shown.filter((text, i) => shown.indexOf(text) !== i))];
  const reasons = [
    ...(lacks.length > 0 ? [`it lacks ${lacks.map((type) => checker.typeToString(type)).join(", ")}`] : []),
    ...(extra.length > 0 ? [`it has ${extra.map((type) => checker.typeToString(type)).join(", ")}, which ${declaredName} doesn't`] : []),
    ...(repeated.length > 0 ? [`it lists ${repeated.join(", ")} more than once`] : []),
  ];
  return reasons.length === 0 && checker.isTypeAssignableTo(runtime, declared) ? undefined : reasons;
}

/**
 * How the call signatures of a runtime function and its declaration differ in what assignability
 * lets through: the number of parameters, and `any` in a parameter or the return type.
 *
 * @param {ts.TypeChecker} checker
 * @param {ts.Type} runtime
 * @param {ts.Type} declared
 * @param {string} declaredName
 * @returns {string[]}
 */
function signatureDifferences(checker, runtime, declared, declaredName) {
  const runtimeSignatures = checker.getSignaturesOfType(runtime, ts.SignatureKind.Call);
  const declaredSignatures = checker.getSignaturesOfType(declared, ts.SignatureKind.Call);
  if (runtimeSignatures.length !== declaredSignatures.length) return [];
  const isAny = (/** @type {ts.Type} */ type) => (type.flags & ts.TypeFlags.Any) !== 0;
  return runtimeSignatures.flatMap((signature, i) => {
    const declaredSignature = declaredSignatures[i];
    const parameters = signature.getParameters();
    const declaredParameters = declaredSignature.getParameters();
    if (parameters.length !== declaredParameters.length) {
      const count = (/** @type {number} */ n) => `${n} parameter${n === 1 ? "" : "s"}`;
      return [`it takes ${count(parameters.length)}, but ${declaredName} declares ${count(declaredParameters.length)}`];
    }
    const anyParameters = parameters
      .filter((parameter, j) => isAny(checker.getTypeOfSymbol(parameter)) !== isAny(checker.getTypeOfSymbol(declaredParameters[j])))
      .map((parameter) => `parameter ${parameter.name}`);
    const anyReturn = isAny(checker.getReturnTypeOfSignature(signature)) !== isAny(checker.getReturnTypeOfSignature(declaredSignature));
    const anys = [...anyParameters, ...(anyReturn ? ["return type"] : [])];
    return anys.length > 0 ? [`only one side types its ${anys.join(", ")} as any`] : [];
  });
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
