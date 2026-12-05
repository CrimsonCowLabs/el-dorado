// @ts-check
// Preloaded by the root `npm run dev` and `npm start` (`node --import`): loads the repo
// root's .env into this process before concurrently starts the api and web, which then
// inherit it, so both sides see the same values (API_KEY included). Docker doesn't run
// these scripts; compose reads .env on the host instead.
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { applyEnvFile } from "./load-env.mjs";

applyEnvFile(join(dirname(fileURLToPath(import.meta.url)), "..", ".env"));
