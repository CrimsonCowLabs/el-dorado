// @ts-check
// A stand-in "hosted API" for the example plugin (ADR-0008, eodgooch/OpenTerminal#146): plays the role of the
// real paid service a real plugin would call through the core's hosted-API client, so the
// whole proxy path (key attached, cached, purged on 401/403, status classified, deprecation
// surfaced) can be exercised and demonstrated with no real external service.
//
// Not wired into the running app by anything other than this plugin's own tests: server.js
// only talks to a `baseUrl`, and this stub is just one thing that can sit at that URL. A real
// paid plugin would point its EXAMPLE_PLUGIN_HOSTED_BASE_URL-equivalent at its own hosted
// service instead.
//
// Rejects any bearer token other than DEMO_HOSTED_TOKEN below with 401 -- a toy stand-in for
// "the hosted API decides accept/reject" (ADR-0008); this stub does not implement real
// licensing, it just needs *some* rule to show the accept/reject path.
import express from "express";
import { pickProverb } from "./proverbs.js";

/** The only bearer token this stub accepts. Not a secret -- it's checked into this MIT repo
 * on purpose, as the "valid key" half of the demonstration. */
export const DEMO_HOSTED_TOKEN = "demo-hosted-token";

/** How the stub's /status answers the demo token: 200, 403, or never (a timeout). */
/** @typedef {"ok" | "not-included" | "timeout"} StubStatusMode */

/**
 * Builds the stub's Express app. `simulate` query params on /proverb let a caller force a
 * particular response for testing/demo without a real failure condition:
 *   ?simulate=rate-limited -> 429, regardless of the bearer token
 *   ?simulate=deprecated   -> otherwise-normal response with a Deprecation header set
 *
 * GET /status is the example plugin's `statusPath` (Plugin API 1.1.0, eodgooch/OpenTerminal#180). It answers 401 to
 * any token but DEMO_HOSTED_TOKEN, and to that one as `statusMode()` says: 200, 403 (the
 * account's license doesn't include this plugin) or no answer at all (a timeout).
 *
 * @param {{ statusMode?: () => StubStatusMode }} [options]
 */
export function createHostedApiStub({ statusMode = () => "ok" } = {}) {
  const app = express();
  app.get("/status", (req, res) => {
    if (req.get("authorization") !== `Bearer ${DEMO_HOSTED_TOKEN}`) {
      return res.status(401).json({ error: "invalid or missing license key" });
    }
    const mode = statusMode();
    if (mode === "timeout") return; // never answers; the caller's own timeout gives up
    if (mode === "not-included") return res.status(403).json({ error: "not included in this license" });
    res.json({ status: "active" });
  });
  app.get("/proverb", (req, res) => {
    if (req.query.simulate === "deprecated") res.set("Deprecation", "true");
    if (req.query.simulate === "rate-limited") return res.status(429).json({ error: "rate limited" });

    const auth = req.get("authorization") ?? "";
    if (auth !== `Bearer ${DEMO_HOSTED_TOKEN}`) return res.status(401).json({ error: "invalid or missing license key" });

    const topic = typeof req.query.topic === "string" ? req.query.topic : undefined;
    res.json({ ...pickProverb(topic), servedAt: new Date().toISOString() });
  });
  return app;
}

/**
 * Starts the stub on an ephemeral local port for tests (and for anyone who wants to run
 * `node hostedApiStub.js` locally to see the example plugin's "ok" happy path -- without
 * EXAMPLE_PLUGIN_HOSTED_BASE_URL set, the plugin's real hosted base URL is a deliberately
 * unreachable .invalid domain, so it demonstrates the "unreachable" unavailable state by
 * default with no setup at all).
 */
export function startHostedApiStub() {
  /** @type {StubStatusMode} */
  let mode = "ok";
  const server = createHostedApiStub({ statusMode: () => mode }).listen(0);
  return new Promise((resolve) => {
    server.once("listening", () => {
      const { port } = /** @type {import("node:net").AddressInfo} */ (server.address());
      resolve({
        baseUrl: `http://127.0.0.1:${port}`,
        /** Switches how /status answers the demo token from now on. @param {StubStatusMode} next */
        setStatus: (next) => {
          mode = next;
        },
        close: () =>
          new Promise((r) => {
            // A /status left hanging in "timeout" mode would otherwise hold close() open.
            server.closeAllConnections();
            server.close(() => r(undefined));
          }),
      });
    });
  });
}

/* c8 ignore start -- manual-run convenience, not exercised by the test suite */
if (import.meta.url === `file://${process.argv[1]}`) {
  const { baseUrl } = await startHostedApiStub();
  console.log(`[example-plugin hosted API stub] listening at ${baseUrl}`);
  console.log(`Try: EXAMPLE_PLUGIN_HOSTED_BASE_URL=${baseUrl} ELDORADO_LICENSE_KEY=${DEMO_HOSTED_TOKEN} npm run dev -w server`);
}
/* c8 ignore stop */
