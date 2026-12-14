// @ts-check
// Runs concurrently for the root `npm run dev` and `npm start`, passing it this script's
// arguments, after loading the repo root's .env into this process (eodgooch/OpenTerminal#183), so the api and
// web it starts both inherit the same values (API_KEY included). concurrently's bin is
// found from its package.json (eodgooch/OpenTerminal#188) rather than a path inside the package. Docker doesn't
// run this; compose reads .env on the host instead.
import { spawn } from "node:child_process";
import { join } from "node:path";
import { findBin } from "./find-bin.mjs";
import { applyEnvFile } from "./load-env.mjs";

const root = join(import.meta.dirname, "..");
applyEnvFile(join(root, ".env"));

let bin;
try {
  bin = findBin("concurrently", root);
} catch (err) {
  console.error(/** @type {Error} */ (err).message);
  process.exit(1);
}
const child = spawn(process.execPath, [bin, ...process.argv.slice(2)], { stdio: "inherit" });
child.on("error", (err) => {
  console.error(`Couldn't start concurrently: ${err.message}`);
  process.exit(1);
});

// Forward signals so a `kill` of this process alone still stops the api and web. Ctrl+C
// signals the whole process group, so concurrently then gets SIGINT both from the terminal
// and from us; it handles the repeat (checked against running concurrently directly).
// Either way we wait for concurrently to stop the api and web, then exit as it did.
const signals = /** @type {const} */ (["SIGINT", "SIGTERM", "SIGHUP"]);
const forward = (/** @type {NodeJS.Signals} */ signal) => child.kill(signal);
for (const signal of signals) process.on(signal, forward);

child.on("exit", (code, signal) => {
  for (const s of signals) process.off(s, forward);
  if (signal) process.kill(process.pid, signal);
  else process.exit(code ?? 1);
});
