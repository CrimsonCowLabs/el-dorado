// The server's one shared AI tool registry, with every built-in tool registered on load.
// The chat route reads its tool list and dispatches Tool Calls from here; the plugin loader
// (eodgooch/OpenTerminal#145) will register plugin tools into this same instance after the built-ins.
import { createAiToolRegistry } from "./toolRegistry.js";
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
import { GET_SETTINGS_TOOL, runGetSettingsTool } from "./settingsTools.js";
import { GET_APP_HELP_TOOL, runGetAppHelpTool } from "./helpTools.js";
import { PROPOSE_SETTING_CHANGE_TOOL, runProposeSettingChangeTool } from "./setSettingTools.js";
import { RECORD_BROKER_FILLS_TOOL, runRecordBrokerFillsTool } from "./brokerFillTools.js";

export const aiToolRegistry = createAiToolRegistry();

// Registration order is the order the model sees the tools in every chat request; it
// matches the hand-kept list this replaced (eodgooch/OpenTerminal#144), so don't reorder casually.
aiToolRegistry.register({ def: NEWS_SEARCH_TOOL, run: runNewsSearchTool });
aiToolRegistry.register({ def: GET_QUOTE_TOOL, run: runGetQuoteTool });
aiToolRegistry.register({ def: GET_OPTION_CHAIN_TOOL, run: runGetOptionChainTool });
aiToolRegistry.register({ def: MEMORY_WRITE_TOOL, run: runWriteMemoryTool });
aiToolRegistry.register({ def: MEMORY_SEARCH_TOOL, run: runSearchMemoryTool });
aiToolRegistry.register({ def: PROPOSE_TRANSACTION_TOOL, run: runProposeTransactionTool });
aiToolRegistry.register({ def: GET_TRANSACTION_HISTORY_TOOL, run: runGetTransactionHistoryTool });
// The AI proposes an order only as a Pending Order (ADR-0011, eodgooch/OpenTerminal#202); it never sends one.
aiToolRegistry.register({ def: PROPOSE_ORDER_TOOL, run: runProposeOrderTool });
// And a Cash Balance only as a SET_CASH Pending Action (ADR-0019, #55).
aiToolRegistry.register({ def: PROPOSE_CASH_BALANCE_TOOL, run: runProposeCashBalanceTool });
// Valuation history from Daily Valuations is read-only (ADR-0020, #58).
aiToolRegistry.register({ def: GET_VALUATION_HISTORY_TOOL, run: runGetValuationHistoryTool });
// A statement is imported only as Pending Actions: opening Transactions and a SET_CASH (ADR-0019, #59).
aiToolRegistry.register({ def: PROPOSE_STATEMENT_IMPORT_TOOL, run: runProposeStatementImportTool });
// A Credit Spread is closed at one net debit, as a Broker fills it, only as a CLOSE_SPREAD Pending Action (ADR-0022).
aiToolRegistry.register({ def: PROPOSE_CLOSE_CREDIT_SPREAD_TOOL, run: runProposeCloseCreditSpreadTool });
// But fills a screenshot shows the broker already filled are written at once, each undoable (ADR-0023).
aiToolRegistry.register({ def: RECORD_BROKER_FILLS_TOOL, run: runRecordBrokerFillsTool });
// The User's settings are read only, with no secret's value (ADR-0030, #220).
aiToolRegistry.register({ def: GET_SETTINGS_TOOL, run: runGetSettingsTool });
// App Help: steps in the app's own labels and a link, read-only, also for each change ADR-0030 refuses (#221).
aiToolRegistry.register({ def: GET_APP_HELP_TOOL, run: runGetAppHelpTool });
// And changed only as a SET_SETTING Pending Action, never more powerful, never a secret (ADR-0030, #222).
aiToolRegistry.register({ def: PROPOSE_SETTING_CHANGE_TOOL, run: runProposeSettingChangeTool });
