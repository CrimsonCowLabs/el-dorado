import express from "express";
import { describe, expect, it } from "vitest";
import registerExamplePlugin from "./server.js";
import { pickProverb } from "./proverbs.js";

function fakeApi() {
  /** @type {import("@openterminal/plugin-api").PluginAiTool[]} */
  const tools = [];
  /** @type {import("@openterminal/plugin-api").PluginRouter[]} */
  const routers = [];
  return {
    tools,
    routers,
    api: {
      pluginId: "example",
      routePrefix: "/api/plugins/example",
      registerAiTool: (/** @type {any} */ t) => tools.push(t),
      registerRouter: (/** @type {any} */ r) => routers.push(r),
    },
  };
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

  it("registers a router serving GET /proverb", async () => {
    const { api, routers } = fakeApi();
    await registerExamplePlugin(api);
    expect(routers).toHaveLength(1);

    const app = express();
    app.use("/api/plugins/example", routers[0]);
    const server = app.listen(0);
    await new Promise((r) => server.once("listening", r));
    try {
      const res = await fetch(`http://127.0.0.1:${server.address().port}/api/plugins/example/proverb?topic=crowd`);
      expect(res.status).toBe(200);
      const body = await res.json();
      expect(body.topic).toBe("crowd");
      expect(typeof body.proverb).toBe("string");
      expect(typeof body.servedAt).toBe("string");
    } finally {
      server.close();
    }
  });
});

describe("pickProverb", () => {
  it("falls back to any topic for an unknown one", () => {
    expect(pickProverb("nonsense", () => 0)).toEqual({ topic: "risk", proverb: "Cut your losses short and let your winners run." });
  });
});
