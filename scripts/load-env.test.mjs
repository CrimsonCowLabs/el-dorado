// Run with `npm run test:scripts` (node's built-in test runner; no dependencies).
import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { applyEnvFile } from "./load-env.mjs";

function envFile(contents) {
  const file = join(mkdtempSync(join(tmpdir(), "load-env-")), ".env");
  writeFileSync(file, contents);
  return file;
}

test("sets the variables a .env file names", () => {
  const env = {};
  applyEnvFile(envFile("ANTHROPIC_API_KEY=sk-ant-test\nLLM_MODEL=\"claude x\" # comment\n"), env);
  assert.deepEqual(env, { ANTHROPIC_API_KEY: "sk-ant-test", LLM_MODEL: "claude x" });
});

test("a variable already set in the environment wins over the .env file", () => {
  const env = { ANTHROPIC_API_KEY: "from-shell" };
  applyEnvFile(envFile("ANTHROPIC_API_KEY=from-file\n"), env);
  assert.deepEqual(env, { ANTHROPIC_API_KEY: "from-shell" });
});

// A .env copied from .env.example keeps its empty lines. Setting DATA_DIR="" or API_HOST=""
// would break the server's `?? default` fallbacks, so an empty line means "not set",
// as `${VAR:-}` does in docker-compose.yml.
test("an empty value in the .env file leaves the variable unset", () => {
  const env = {};
  applyEnvFile(envFile("DATA_DIR=\nAPI_HOST=\nFINNHUB_API_KEY=fh\n"), env);
  assert.deepEqual(env, { FINNHUB_API_KEY: "fh" });
});

test("a variable set empty in the environment counts as unset, so the .env file fills it", () => {
  const env = { ANTHROPIC_API_KEY: "" };
  applyEnvFile(envFile("ANTHROPIC_API_KEY=from-file\n"), env);
  assert.deepEqual(env, { ANTHROPIC_API_KEY: "from-file" });
});

test("a missing .env file changes nothing and doesn't throw", () => {
  const env = { A: "1" };
  applyEnvFile(join(mkdtempSync(join(tmpdir(), "load-env-")), ".env"), env);
  assert.deepEqual(env, { A: "1" });
});
