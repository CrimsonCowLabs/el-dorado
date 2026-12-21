// @ts-check
// The release workflow's first step (.github/workflows/release-plugin-api.yml, #143): refuses a
// `plugin-api-v*` tag that may not publish, in seconds, before anything is installed. Publishes
// nothing and needs no dependencies.
//
// Usage: node scripts/plugin-api-release-guard.mjs <tag>
// In a workflow step it also sets the output `dist-tag`, for `npm publish --tag`.

import { appendFileSync, readFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

/** `plugin-api-vX.Y.Z`, or a prerelease such as `plugin-api-vX.Y.Z-rc.0`. */
const RELEASE_TAG = /^plugin-api-v(\d+\.\d+\.\d+(-[0-9A-Za-z.-]+)?)$/;

/**
 * @typedef {(name: string) => Promise<string[] | null>} RegistryLookup
 *   the versions of a package on npm, or null when npm has no such package at all
 */

/**
 * Asks the public npm registry. Anything but an answer or a 404 throws, so an npm outage never
 * reads as "not published".
 *
 * @param {string} name
 * @param {(url: string, init?: RequestInit) => Promise<Response>} fetchImpl
 * @returns {Promise<string[] | null>}
 */
export async function npmVersions(name, fetchImpl = fetch) {
  const url = `https://registry.npmjs.org/${name.replace("/", "%2F")}`;
  const response = await fetchImpl(url, {
    headers: { accept: "application/vnd.npm.install-v1+json" },
    signal: AbortSignal.timeout(30_000),
  });
  if (response.status === 404) return null;
  if (!response.ok) throw new Error(`npm answered ${response.status} for ${url}`);
  const { versions } = await response.json();
  return Object.keys(versions);
}

/**
 * Throws unless `tag` may publish the Plugin API package in `packageDir`.
 *
 * @param {{ tag: string; packageDir: string; lookup: RegistryLookup }} options
 * @returns {Promise<{ name: string; version: string; distTag: string }>} what to publish
 */
export async function guardPluginApiRelease({ tag, packageDir, lookup }) {
  const [, version, prerelease] = RELEASE_TAG.exec(tag) ?? [];
  if (!version) throw new Error(`"${tag}" isn't a Plugin API release tag, such as plugin-api-v2.11.0`);
  const { name, version: manifestVersion } = JSON.parse(readFileSync(join(packageDir, "package.json"), "utf8"));
  if (version !== manifestVersion) {
    throw new Error(`The tag ${tag} names ${version}, but the package's manifest is ${manifestVersion}`);
  }
  const { PLUGIN_API_VERSION } = await import(pathToFileURL(join(packageDir, "index.js")).href);
  if (version !== PLUGIN_API_VERSION) {
    throw new Error(`The tag ${tag} names ${version}, but PLUGIN_API_VERSION is ${PLUGIN_API_VERSION}`);
  }
  const published = await lookup(name);
  if (published?.includes(version)) throw new Error(`${name}@${version} is already on npm`);
  // npm needs a dist-tag for a prerelease, and `latest` is what a plain `npm install` gets.
  return { name, version, distTag: prerelease ? "next" : "latest" };
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  try {
    const packageDir = join(dirname(fileURLToPath(import.meta.url)), "..", "packages", "plugin-api");
    const { name, version, distTag } = await guardPluginApiRelease({ tag: process.argv[2] ?? "", packageDir, lookup: npmVersions });
    if (process.env.GITHUB_OUTPUT) appendFileSync(process.env.GITHUB_OUTPUT, `dist-tag=${distTag}\n`);
    console.log(`[plugin-api] ${name}@${version} may publish, as ${distTag}`);
  } catch (err) {
    console.error(`[plugin-api] ${err instanceof Error ? err.message : String(err)}`);
    process.exit(1);
  }
}
