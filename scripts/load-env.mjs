import { readFileSync } from "node:fs";
import { parseEnv } from "node:util";

/**
 * Copies the variables in the .env file at `path` into `env` (#183). A variable `env`
 * already has wins over the file, so one exported in the shell overrides `.env`. An empty
 * value (`KEY=`, as in a copy of .env.example) is skipped, the way `${KEY:-}` leaves it
 * empty in docker-compose.yml: the server's defaults and UI Settings stay in charge. A
 * missing file changes nothing.
 */
export function applyEnvFile(path, env = process.env) {
  let text;
  try {
    text = readFileSync(path, "utf8");
  } catch (err) {
    if (err.code === "ENOENT") return;
    throw err;
  }
  for (const [name, value] of Object.entries(parseEnv(text))) {
    if (value !== "" && !(name in env)) env[name] = value;
  }
}
