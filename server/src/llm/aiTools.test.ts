import { describe, expect, it } from "vitest";
import { aiToolRegistry } from "./aiTools.js";
import { NEWS_SEARCH_TOOL, runNewsSearchTool } from "./tools.js";
import { MEMORY_WRITE_TOOL, runWriteMemoryTool, MEMORY_SEARCH_TOOL, runSearchMemoryTool } from "./memoryTools.js";
import {
  PROPOSE_TRANSACTION_TOOL,
  runProposeTransactionTool,
  GET_TRANSACTION_HISTORY_TOOL,
  runGetTransactionHistoryTool,
  PROPOSE_CASH_BALANCE_TOOL,
  runProposeCashBalanceTool,
  PROPOSE_CLOSE_CREDIT_SPREAD_TOOL,
  runProposeCloseCreditSpreadTool,
} from "./transactionTools.js";
import { GET_QUOTE_TOOL, runGetQuoteTool, GET_OPTION_CHAIN_TOOL, runGetOptionChainTool } from "./marketTools.js";
import { PROPOSE_ORDER_TOOL, runProposeOrderTool } from "./orderTools.js";
import { GET_VALUATION_HISTORY_TOOL, runGetValuationHistoryTool } from "./valuationTools.js";
import { PROPOSE_STATEMENT_IMPORT_TOOL, runProposeStatementImportTool } from "./statementTools.js";
import { RECORD_BROKER_FILLS_TOOL, runRecordBrokerFillsTool } from "./brokerFillTools.js";
import { GET_SETTINGS_TOOL, runGetSettingsTool } from "./settingsTools.js";
import { GET_APP_HELP_TOOL, runGetAppHelpTool } from "./helpTools.js";
import { PROPOSE_SETTING_CHANGE_TOOL, runProposeSettingChangeTool } from "./setSettingTools.js";

describe("aiToolRegistry (built-ins)", () => {
  // Pins the exact list and order the chat route sent before the registry existed (eodgooch/OpenTerminal#144):
  // each chat request's `tools` must stay exactly what it was, with propose_order (eodgooch/OpenTerminal#202) propose_cash_balance (#55),
  // get_valuation_history (#58) and propose_statement_import (#59) after them, get_settings (#220), get_app_help (#221), and propose_setting_change (#222) last.
  it("offers every built-in tool definition, in the pre-registry order", () => {
    expect(aiToolRegistry.definitions()).toEqual([
      NEWS_SEARCH_TOOL,
      GET_QUOTE_TOOL,
      GET_OPTION_CHAIN_TOOL,
      MEMORY_WRITE_TOOL,
      MEMORY_SEARCH_TOOL,
      PROPOSE_TRANSACTION_TOOL,
      GET_TRANSACTION_HISTORY_TOOL,
      PROPOSE_ORDER_TOOL,
      PROPOSE_CASH_BALANCE_TOOL,
      GET_VALUATION_HISTORY_TOOL,
      PROPOSE_STATEMENT_IMPORT_TOOL,
      PROPOSE_CLOSE_CREDIT_SPREAD_TOOL,
      RECORD_BROKER_FILLS_TOOL,
      GET_SETTINGS_TOOL,
      GET_APP_HELP_TOOL,
      PROPOSE_SETTING_CHANGE_TOOL,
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
    expect(aiToolRegistry.get(PROPOSE_ORDER_TOOL.name)?.run).toBe(runProposeOrderTool);
    expect(aiToolRegistry.get(PROPOSE_CASH_BALANCE_TOOL.name)?.run).toBe(runProposeCashBalanceTool);
    expect(aiToolRegistry.get(GET_VALUATION_HISTORY_TOOL.name)?.run).toBe(runGetValuationHistoryTool);
    expect(aiToolRegistry.get(PROPOSE_STATEMENT_IMPORT_TOOL.name)?.run).toBe(runProposeStatementImportTool);
    expect(aiToolRegistry.get(PROPOSE_CLOSE_CREDIT_SPREAD_TOOL.name)?.run).toBe(runProposeCloseCreditSpreadTool);
    expect(aiToolRegistry.get(RECORD_BROKER_FILLS_TOOL.name)?.run).toBe(runRecordBrokerFillsTool);
    expect(aiToolRegistry.get(GET_SETTINGS_TOOL.name)?.run).toBe(runGetSettingsTool);
    expect(aiToolRegistry.get(GET_APP_HELP_TOOL.name)?.run).toBe(runGetAppHelpTool);
    expect(aiToolRegistry.get(PROPOSE_SETTING_CHANGE_TOOL.name)?.run).toBe(runProposeSettingChangeTool);
  });
});
