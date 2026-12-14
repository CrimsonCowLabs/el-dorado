// @ts-check
import { readFileSync } from "node:fs";
import { parseEnv } from "node:util";

/**
 * Copies the variables in the .env file at `path` into `env` (eodgooch/OpenTerminal#183). A variable `env`
 * already has wins over the file, so one exported in the shell overrides `.env`. An empty
 * value counts as unset on either side, as `${KEY:-}` does in docker-compose.yml: an
 * empty line in the file (`KEY=`, as in a copy of .env.example) is skipped, leaving the
 * server's defaults and UI Settings in charge, and a variable exported empty is filled
 * from the file. A missing file changes nothing.
 *
 * @param {string} path
 * @param {NodeJS.ProcessEnv} [env]
 */
export function applyEnvFile(path, env = process.env) {
  let text;
  try {
    text = readFileSync(path, "utf8");
  } catch (err) {
    if (/** @type {NodeJS.ErrnoException} */ (err).code === "ENOENT") return;
    throw err;
  }
  for (const [name, value] of Object.entries(parseEnv(text))) {
    if (value && !env[name]) env[name] = value;
  }
}
