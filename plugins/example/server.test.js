import express from "express";
import { describe, expect, it } from "vitest";
import registerExamplePlugin from "./server.js";
import { pickProverb } from "./proverbs.js";

/**
 * Fakes the ServerPluginApi the loader hands a plugin's entry, same as before, plus a fake
 * `hostedApiClient` (ADR-0008, #146): the real one's own cache/purge/classify behavior is
 * tested in isolation in server/src/plugins/hostedApiClient.test.ts, so here we only need a
 * stand-in whose `get()` returns whatever `hostedGet` says, to check that this plugin's
 * /proverb route maps a HostedApiResult onto the right HTTP status and JSON body.
 *
 * @param {{ hostedGet?: (path: string) => import("@openterminal/plugin-api").HostedApiResult<any> }} [opts]
 */
function fakeApi(opts = {}) {
  /** @type {import("@openterminal/plugin-api").PluginAiTool[]} */
  const tools = [];
  /** @type {import("@openterminal/plugin-api").PluginRouter[]} */
  const routers = [];
  /** @type {{ baseUrl: string; path: string }[]} */
  const hostedCalls = [];
  const hostedGet = opts.hostedGet ?? (() => ({ ok: true, data: { proverb: "stub", servedAt: "2024-01-01T00:00:00.000Z" }, deprecated: false }));
  return {
    tools,
    routers,
    hostedCalls,
    api: {
      pluginId: "example",
      routePrefix: "/api/plugins/example",
      registerAiTool: (/** @type {any} */ t) => tools.push(t),
      registerRouter: (/** @type {any} */ r) => routers.push(r),
      hostedApiClient: (/** @type {string} */ baseUrl) => ({
        get: async (/** @type {string} */ path) => {
          hostedCalls.push({ baseUrl, path });
          return hostedGet(path);
        },
      }),
    },
  };
}

/** Mounts `router` at root and GETs `path` (e.g. "/proverb?topic=crowd"). */
async function get(router, path) {
  const app = express();
  app.use(router);
  const server = app.listen(0);
  await new Promise((r) => server.once("listening", r));
  try {
    const res = await fetch(`http://127.0.0.1:${server.address().port}${path}`);
    return { status: res.status, body: await res.json() };
  } finally {
    server.close();
  }
}

describe("example plugin server entry", () => {
  it("registers the example_market_proverb tool, which returns a proverb on the asked topic", async () => {
    const { api, tools } = fakeApi();
    await registerExamplePlugin(api);
    expect(tools.map((t) => t.def.name)).toEqual(["example_market_proverb"]);
    const result = await tools[0].run({ topic: "risk" });
    expect(result).toMatchObject({ topic: "risk", source: "OpenTerminal example plugin" });
    expect(typeof result.proverb).toBe("string");
  });

  describe("GET /proverb (ADR-0008, #146: proxied through the plugin's hosted-API client)", () => {
    it("forwards the topic query to the hosted client and returns its data as status ok", async () => {
      const { api, routers, hostedCalls } = fakeApi({
        hostedGet: () => ({ ok: true, data: { topic: "crowd", proverb: "buy the rumour", servedAt: "2024-01-01T00:00:00.000Z" }, deprecated: false }),
      });
      await registerExamplePlugin(api);
      const { status, body } = await get(routers[0], "/proverb?topic=crowd");
      expect(status).toBe(200);
      expect(body).toEqual({ status: "ok", topic: "crowd", proverb: "buy the rumour", servedAt: "2024-01-01T00:00:00.000Z", deprecated: false });
      expect(hostedCalls).toEqual([{ baseUrl: expect.any(String), path: "/proverb?topic=crowd" }]);
    });

    it("omits the topic query when none is given", async () => {
      const { api, routers, hostedCalls } = fakeApi();
      await registerExamplePlugin(api);
      await get(routers[0], "/proverb");
      expect(hostedCalls).toEqual([{ baseUrl: expect.any(String), path: "/proverb" }]);
    });

    it.each([
      ["missing-key", 503],
      ["invalid-key", 401],
      ["rate-limited", 429],
      ["unreachable", 503],
    ])("maps hosted-client reason %s to HTTP %i, with no proverb data in the body", async (reason, httpStatus) => {
      const { api, routers } = fakeApi({ hostedGet: () => ({ ok: false, reason, deprecated: false }) });
      await registerExamplePlugin(api);
      const { status, body } = await get(routers[0], "/proverb");
      expect(status).toBe(httpStatus);
      expect(body).toEqual({ status: reason, deprecated: false });
    });

    it("passes a deprecated:true result through to the browser on success", async () => {
      const { api, routers } = fakeApi({
        hostedGet: () => ({ ok: true, data: { topic: "risk", proverb: "cut losses", servedAt: "2024-01-01T00:00:00.000Z" }, deprecated: true }),
      });
      await registerExamplePlugin(api);
      const { body } = await get(routers[0], "/proverb");
      expect(body.deprecated).toBe(true);
    });

    it("passes a deprecated:true result through to the browser on a classified failure", async () => {
      const { api, routers } = fakeApi({ hostedGet: () => ({ ok: false, reason: "rate-limited", deprecated: true }) });
      await registerExamplePlugin(api);
      const { body } = await get(routers[0], "/proverb");
      expect(body).toEqual({ status: "rate-limited", deprecated: true });
    });
  });
});

describe("pickProverb", () => {
  it("falls back to any topic for an unknown one", () => {
    expect(pickProverb("nonsense", () => 0)).toEqual({ topic: "risk", proverb: "Cut your losses short and let your winners run." });
  });
});
