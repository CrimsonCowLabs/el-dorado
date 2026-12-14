// @ts-check
import { existsSync, readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { dirname, join } from "node:path";

/**
 * The absolute path of the `name` bin of the package `name` installed for `fromDir`
 * (eodgooch/OpenTerminal#188), read from the package's own package.json `bin`, so a release that moves the
 * file doesn't break us. Looks the package up in the node_modules dirs Node would search
 * from `fromDir`, without going through the package's `exports`, which may hide
 * package.json. For an unscoped package whose bin shares its name, such as concurrently.
 *
 * @param {string} name
 * @param {string} fromDir
 * @returns {string}
 */
export function findBin(name, fromDir) {
  const searchDirs = createRequire(join(fromDir, "noop.js")).resolve.paths(name) ?? [];
  const pkgJson = searchDirs
    .map((dir) => join(dir, name, "package.json"))
    .find((path) => existsSync(path));
  if (!pkgJson) {
    throw new Error(`Cannot find package "${name}" from ${fromDir}. Run \`npm install\`.`);
  }
  const { bin } = JSON.parse(readFileSync(pkgJson, "utf8"));
  const file = typeof bin === "string" ? bin : bin?.[name];
  if (typeof file !== "string") {
    throw new Error(`${name} has no "${name}" bin in ${pkgJson}`);
  }
  return join(dirname(pkgJson), file);
}
