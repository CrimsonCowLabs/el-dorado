import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import type { Request, Response } from "express";
import type { ServerPluginEntry } from "@crimsoncowlabs/el-dorado-plugin-api";
import { createMarketDataSourceRegistry } from "./marketDataSources.js";
import { createBrokerRegistry } from "./brokers.js";
import { tempDataDir } from "./dataDir.testSupport.js";

// A plugin tool goes through the same chat loop as a built-in, so its Tool Calls are
// recorded in the Audit Log exactly like any other (eodgooch/OpenTerminal#145 acceptance). Uses the real shared
// aiToolRegistry and AI route, with a throwaway DATA_DIR like the other route tests.
let tmpDir: string;
let db: (typeof import("../db.js"))["db"];
let aiRouter: (typeof import("../routes/ai.js"))["aiRouter"];
let actAs: (typeof import("../auth.js"))["actAs"];
let aiToolRegistry: (typeof import("../llm/aiTools.js"))["aiToolRegistry"];
let loadServerPlugins: (typeof import("./loader.js"))["loadServerPlugins"];
const ORIGINAL_ENV = { ...process.env };

beforeAll(async () => {
  tmpDir = mkdtempSync(join(tmpdir(), "eldorado-plugin-audit-test-"));
  process.env.DATA_DIR = tmpDir;
  ({ db } = await import("../db.js"));
  ({ actAs } = await import("../auth.js"));
  ({ aiRouter } = await import("../routes/ai.js"));
  ({ aiToolRegistry } = await import("../llm/aiTools.js"));
  ({ loadServerPlugins } = await import("./loader.js"));
});

afterAll(() => {
  vi.unstubAllGlobals();
  db.close();
  rmSync(tmpDir, { recursive: true, force: true });
  process.env = { ...ORIGINAL_ENV };
});

const proverbPlugin: ServerPluginEntry = (api) => {
  api.registerAiTool({
    def: { name: "audit_test_proverb", description: "a proverb", parameters: { type: "object", properties: { topic: { type: "string" } } } },
    run: async (args) => ({ proverb: `about ${String(args.topic)}` }),
  });
};

function anthropicReply(body: unknown) {
  return { ok: true, status: 200, headers: new Headers({ "content-type": "application/json" }), json: async () => body, text: async () => JSON.stringify(body) };
}

describe("a plugin AI tool called by the assistant", () => {
  it("is offered to the model, runs, and is recorded in the Audit Log as a tool_call", async () => {
    await loadServerPlugins({
      plugins: [{ name: "proverbs", enabled: true }],
      readPackageJson: () => ({ eldorado: { id: "proverbs", pluginApi: 2 }, exports: { "./server": "./server.js" } }),
      importServerEntry: async () => ({ default: proverbPlugin }),
      toolRegistry: aiToolRegistry,
      marketDataSources: createMarketDataSourceRegistry(),
      brokers: createBrokerRegistry(),
      dataDir: tempDataDir(),
      log: () => {},
    });

    delete process.env.LLM_PROVIDER;
    process.env.ANTHROPIC_API_KEY = "test-key";
    const replies = [
      { stop_reason: "tool_use", content: [{ type: "tool_use", id: "call_1", name: "audit_test_proverb", input: { topic: "risk" } }] },
      { stop_reason: "end_turn", content: [{ type: "text", text: "Here's one." }] },
    ];
    const fetchMock = vi.fn().mockImplementation(async () => anthropicReply(replies.shift()));
    vi.stubGlobal("fetch", fetchMock);

    const layer = (aiRouter as any).stack.find((l: any) => l.route?.path === "/chat");
    const res = { status: vi.fn().mockReturnThis(), json: vi.fn().mockReturnThis() } as unknown as Response;
    const req = { body: { messages: [{ role: "user", content: "Give me a proverb about risk" }] } } as unknown as Request;
    actAs()(req, res, () => {});
    await layer.route.stack[0].handle(req, res, () => {});

    expect(res.json).toHaveBeenCalledWith({ text: "Here's one.", toolCalls: [{ name: "audit_test_proverb", arguments: { topic: "risk" } }] });
    const firstBody = JSON.parse(fetchMock.mock.calls[0][1].body);
    expect(firstBody.tools.map((t: { name: string }) => t.name)).toContain("audit_test_proverb");

    const row = db
      .prepare("SELECT summary, detail FROM audit_log WHERE event_type = 'tool_call' ORDER BY id DESC LIMIT 1")
      .get() as { summary: string; detail: string };
    expect(row.summary).toBe('audit_test_proverb({"topic":"risk"})');
    expect(JSON.parse(row.detail)).toEqual({ name: "audit_test_proverb", arguments: { topic: "risk" }, result: { proverb: "about risk" } });
  });
});
