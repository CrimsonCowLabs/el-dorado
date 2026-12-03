import { describe, expect, it } from "vitest";
import { aiToolRegistry } from "./aiTools.js";
import { NEWS_SEARCH_TOOL, runNewsSearchTool } from "./tools.js";
import { MEMORY_WRITE_TOOL, runWriteMemoryTool, MEMORY_SEARCH_TOOL, runSearchMemoryTool } from "./memoryTools.js";
import {
  PROPOSE_TRANSACTION_TOOL,
  runProposeTransactionTool,
  GET_TRANSACTION_HISTORY_TOOL,
  runGetTransactionHistoryTool,
} from "./transactionTools.js";
import { GET_QUOTE_TOOL, runGetQuoteTool, GET_OPTION_CHAIN_TOOL, runGetOptionChainTool } from "./marketTools.js";

describe("aiToolRegistry (built-ins)", () => {
  // Pins the exact list and order the chat route sent before the registry existed (#144):
  // each chat request's `tools` must stay exactly what it was.
  it("offers every built-in tool definition, in the pre-registry order", () => {
    expect(aiToolRegistry.definitions()).toEqual([
      NEWS_SEARCH_TOOL,
      GET_QUOTE_TOOL,
      GET_OPTION_CHAIN_TOOL,
      MEMORY_WRITE_TOOL,
      MEMORY_SEARCH_TOOL,
      PROPOSE_TRANSACTION_TOOL,
      GET_TRANSACTION_HISTORY_TOOL,
    ]);
  });

  it("pairs each built-in name with the runner the old dispatch switch called", () => {
    expect(aiToolRegistry.get(NEWS_SEARCH_TOOL.name)?.run).toBe(runNewsSearchTool);
    expect(aiToolRegistry.get(GET_QUOTE_TOOL.name)?.run).toBe(runGetQuoteTool);
    expect(aiToolRegistry.get(GET_OPTION_CHAIN_TOOL.name)?.run).toBe(runGetOptionChainTool);
    expect(aiToolRegistry.get(MEMORY_WRITE_TOOL.name)?.run).toBe(runWriteMemoryTool);
    expect(aiToolRegistry.get(MEMORY_SEARCH_TOOL.name)?.run).toBe(runSearchMemoryTool);
    expect(aiToolRegistry.get(PROPOSE_TRANSACTION_TOOL.name)?.run).toBe(runProposeTransactionTool);
    expect(aiToolRegistry.get(GET_TRANSACTION_HISTORY_TOOL.name)?.run).toBe(runGetTransactionHistoryTool);
  });
});
