import { describe, expect, it, vi } from "vitest";
import { createAiToolRegistry, executeToolCall, type AiTool } from "./toolRegistry.js";
import type { ToolDef } from "./types.js";

function def(name: string): ToolDef {
  return { name, description: `${name} tool`, parameters: { type: "object", properties: {}, required: [] } };
}

function tool(name: string, run: AiTool["run"] = async () => ({ ok: true })): AiTool {
  return { def: def(name), run };
}

describe("createAiToolRegistry", () => {
  it("starts empty", () => {
    expect(createAiToolRegistry().definitions()).toEqual([]);
  });

  it("lists registered definitions in registration order", () => {
    const registry = createAiToolRegistry();
    registry.register(tool("b"));
    registry.register(tool("a"));
    registry.register(tool("c"));
    expect(registry.definitions().map((d) => d.name)).toEqual(["b", "a", "c"]);
  });

  it("looks a tool up by name, and returns undefined for an unregistered name", () => {
    const registry = createAiToolRegistry();
    const quote = tool("get_quote");
    registry.register(quote);
    expect(registry.get("get_quote")).toBe(quote);
    expect(registry.get("nope")).toBeUndefined();
  });

  it("throws when a second tool registers an already-taken name", () => {
    const registry = createAiToolRegistry();
    registry.register(tool("search_news"));
    expect(() => registry.register(tool("search_news"))).toThrow(/search_news.*already registered/);
    // The failed registration must not have replaced or duplicated the original.
    expect(registry.definitions().map((d) => d.name)).toEqual(["search_news"]);
  });

  it("hands out a copy of the definitions list, so a caller can't reorder or extend the registry", () => {
    const registry = createAiToolRegistry();
    registry.register(tool("a"));
    registry.definitions().push(def("injected"));
    expect(registry.definitions().map((d) => d.name)).toEqual(["a"]);
  });

  // A switched-off Plugin's tools (ADR-0010, eodgooch/OpenTerminal#176): asked on every call, so a change applies
  // to the next chat request.
  it("leaves out a tool whose enabled check says no, asking again each time", () => {
    const registry = createAiToolRegistry();
    let on = false;
    registry.register(tool("a"));
    registry.register({ ...tool("b"), enabled: () => on });
    expect(registry.definitions().map((d) => d.name)).toEqual(["a"]);
    on = true;
    expect(registry.definitions().map((d) => d.name)).toEqual(["a", "b"]);
  });
});

describe("executeToolCall", () => {
  it("dispatches to the named tool's runner with the call's arguments and returns its result", async () => {
    const registry = createAiToolRegistry();
    const run = vi.fn().mockResolvedValue({ ok: true, quote: { symbol: "AAPL" } });
    const other = vi.fn();
    registry.register(tool("get_quote", run));
    registry.register(tool("search_news", other));

    const result = await executeToolCall(registry, { name: "get_quote", arguments: { symbol: "AAPL" } }, { userId: 1 });

    expect(result).toEqual({ ok: true, quote: { symbol: "AAPL" } });
    expect(run).toHaveBeenCalledWith({ symbol: "AAPL" }, { userId: 1 });
    expect(other).not.toHaveBeenCalled();
  });

  it("returns the unknown-tool error result for a name nothing registered", async () => {
    const registry = createAiToolRegistry();
    registry.register(tool("get_quote"));
    await expect(executeToolCall(registry, { name: "delete_everything", arguments: {} }, { userId: 1 })).resolves.toEqual({
      ok: false,
      error: 'unknown tool "delete_everything"',
    });
  });

  it("refuses a switched-off tool without running it", async () => {
    const registry = createAiToolRegistry();
    const run = vi.fn();
    registry.register({ ...tool("plugin_tool", run), enabled: () => false });
    await expect(executeToolCall(registry, { name: "plugin_tool", arguments: {} }, { userId: 1 })).resolves.toEqual({
      ok: false,
      error: 'tool "plugin_tool" is switched off',
    });
    expect(run).not.toHaveBeenCalled();
  });

  it("turns a runner that throws into an error result instead of rejecting", async () => {
    const registry = createAiToolRegistry();
    registry.register(
      tool("boom", async () => {
        throw new Error("upstream exploded");
      })
    );
    await expect(executeToolCall(registry, { name: "boom", arguments: {} }, { userId: 1 })).resolves.toEqual({
      ok: false,
      error: "upstream exploded",
    });
  });

  it("stringifies a non-Error throw", async () => {
    const registry = createAiToolRegistry();
    registry.register(
      tool("boom", async () => {
        throw "plain string";
      })
    );
    await expect(executeToolCall(registry, { name: "boom", arguments: {} }, { userId: 1 })).resolves.toEqual({
      ok: false,
      error: "plain string",
    });
  });
});
