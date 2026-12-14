// The AI tool registry (eodgooch/OpenTerminal#144): one place where a tool's definition (what the LLM Provider is
// told about) and its runner (what a Tool Call with that name executes) are registered
// together, replacing the AI route's hand-kept tool list and dispatch switch that had to be
// edited in lockstep. Built-in tools register through exactly the same `register` call a
// Plugin's server entry will use (ADR-0008, eodgooch/OpenTerminal#145), so a plugin tool is no different from core.
import type { ToolCall, ToolDef } from "./types.js";

/**
 * Executes one Tool Call's arguments and resolves to the result handed back to the model.
 *
 * Takes only the arguments, because that is all any tool's runner has ever needed from the
 * chat route: the db, the single-portfolio lookup, Pending Action creation and Audit Log
 * writes are all owned by the tool's own module. If a future tool (e.g. a plugin's) needs
 * something only the route can supply, a second, context parameter can be added then
 * without breaking existing one-parameter runners.
 */
export type AiToolRunner = (args: Record<string, unknown>) => Promise<unknown>;

export interface AiTool {
  def: ToolDef;
  run: AiToolRunner;
  /**
   * Whether the tool is switched on right now; left out means always. Asked on every call,
   * so a switched-off Plugin's tools (ADR-0010, eodgooch/OpenTerminal#176) drop out of the next chat request
   * with no restart. The plugin loader sets it; built-ins never do.
   */
  enabled?: () => boolean;
}

function isOn(tool: AiTool): boolean {
  return tool.enabled?.() ?? true;
}

export interface AiToolRegistry {
  /** Adds a tool. Throws if its name is already taken, so a clash fails loudly at startup. */
  register(tool: AiTool): void;
  get(name: string): AiTool | undefined;
  /** Every switched-on tool's definition, in registration order (the order the model sees them). */
  definitions(): ToolDef[];
}

export function createAiToolRegistry(): AiToolRegistry {
  // A Map keeps insertion order, which is what keeps definitions() in registration order.
  const tools = new Map<string, AiTool>();
  return {
    register(tool) {
      // Silently letting the later registration win would make whichever tool registered
      // last shadow the other's runner while the model still sees one definition; a name
      // clash (e.g. a plugin reusing a built-in's name) is a wiring bug to surface at boot.
      if (tools.has(tool.def.name)) {
        throw new Error(`AI tool "${tool.def.name}" is already registered`);
      }
      tools.set(tool.def.name, tool);
    },
    get(name) {
      return tools.get(name);
    },
    definitions() {
      return [...tools.values()].filter(isOn).map((t) => t.def);
    },
  };
}

// Always resolves (never rejects), even if a tool implementation throws unexpectedly:
// the chat route runs these inside a Promise.all per round, so one tool's failure must
// surface back to the model as an error result rather than aborting every other tool
// call in the same round, and the whole in-flight chat turn, with an unhandled rejection.
export async function executeToolCall(registry: AiToolRegistry, call: Pick<ToolCall, "name" | "arguments">): Promise<unknown> {
  try {
    const tool = registry.get(call.name);
    if (!tool) return { ok: false, error: `unknown tool "${call.name}"` };
    // The model was never offered it this turn, but may still name it (e.g. from history).
    if (!isOn(tool)) return { ok: false, error: `tool "${call.name}" is switched off` };
    return await tool.run(call.arguments);
  } catch (err) {
    return { ok: false, error: err instanceof Error ? err.message : String(err) };
  }
}
