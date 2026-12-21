// Pins what may run on GitHub Actions (#143): only the Plugin API's release, only from its tag,
// with only the permissions trusted publishing needs. Run with `npm run test:scripts`
// after an install: unlike the other script tests, it needs a dependency, to parse the YAML.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync, readdirSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import yaml from "js-yaml";

const workflowsDir = join(dirname(fileURLToPath(import.meta.url)), "..", ".github", "workflows");
// npm's trusted publisher names this file (#142), so renaming it breaks publishing.
const RELEASE_WORKFLOW = "release-plugin-api.yml";

const readRelease = () => yaml.load(readFileSync(join(workflowsDir, RELEASE_WORKFLOW), "utf8"));

/** The workflow's only job, whatever it's called. */
function releaseJob() {
  const jobs = Object.values(readRelease().jobs);
  assert.equal(jobs.length, 1, "one job");
  return jobs[0];
}

test("the release workflow is the only workflow: ci.yml is gone, and everyday CI never runs on GitHub", () => {
  assert.deepEqual(readdirSync(workflowsDir), [RELEASE_WORKFLOW]);
});

test("only pushing a plugin-api-v* tag starts it: no branch push, pull request or schedule", () => {
  assert.deepEqual(readRelease().on, { push: { tags: ["plugin-api-v*"] } });
});

test("it may read the repo and get an OIDC token, and nothing else, with no job overriding that", () => {
  assert.deepEqual(readRelease().permissions, { contents: "read", "id-token": "write" });
  assert.equal(releaseJob().permissions, undefined);
});

test("two releases never run at once, and one in progress is never cancelled", () => {
  assert.deepEqual(readRelease().concurrency, { group: "release-plugin-api", "cancel-in-progress": false });
});

test("its one job is short, on ubuntu-latest, and uses only GitHub's checkout and setup-node", () => {
  const job = releaseJob();
  assert.equal(job["runs-on"], "ubuntu-latest");
  assert.ok(job["timeout-minutes"] <= 15, "a short timeout");
  const actions = job.steps.filter((step) => step.uses).map((step) => step.uses.split("@")[0]);
  assert.deepEqual(actions, ["actions/checkout", "actions/setup-node"]);
  // Node 24.5.0 is the first to bundle npm 11.5.1, which trusted publishing needs.
  assert.equal(job.steps[1].with["node-version"], ">=24.5.0 <25");
});

test("the guard runs before the install, the package's checks before the publish, and the publish last", () => {
  const commands = releaseJob()
    .steps.filter((step) => step.run)
    .map((step) => step.run.trim());

  assert.deepEqual(commands, [
    'node scripts/plugin-api-release-guard.mjs "$GITHUB_REF_NAME"',
    "npm ci --ignore-scripts",
    "npm test -w packages/plugin-api",
    "npm run typecheck -w packages/plugin-api",
    "npm run check:plugin-api-tarball",
    'npm publish -w packages/plugin-api --provenance --access public --tag "$DIST_TAG"',
  ]);
});

test("no step may fail and let the publish go on, and no secret is used", () => {
  for (const step of releaseJob().steps) {
    assert.equal(step["continue-on-error"], undefined);
    assert.equal(step.if, undefined);
  }
  assert.doesNotMatch(readFileSync(join(workflowsDir, RELEASE_WORKFLOW), "utf8"), /secrets\.|NODE_AUTH_TOKEN|NPM_TOKEN/);
});
