import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { APP_LABELS, type AppLabelId } from "@crimsoncowlabs/el-dorado-settings-catalogue/help";

// The App Help catalogue's labels (#221): the assistant's steps name the app's buttons and pages
// from APP_LABELS, so each one must be what the app renders. Each label is rendered from the
// constant by the file below, so renaming it renames both; this fails if a file stops rendering
// one (typing the words in again instead), or if a label is added with nowhere that shows it.

const RENDERED_BY: Record<AppLabelId, string[]> = {
  WORKSPACE: ["appPages.ts"],
  ACCOUNTS: ["appPages.ts"],
  SETTINGS: ["appPages.ts"],
  ADD_WIDGET: ["../components/Sidebar.tsx"],
  PORTFOLIO_WIDGET: ["../components/builtinWidgets.ts"],
  PORTFOLIO_MENU: ["../components/builtinWidgets.ts"],
  LINK_ACCOUNT: ["../components/widgets/PortfolioWidget.tsx"],
  LINK: ["../components/widgets/LinkAccountForm.tsx"],
  ACCOUNT_TYPE: ["../components/widgets/LinkAccountForm.tsx"],
  LINK_INTO: ["../components/widgets/LinkAccountForm.tsx"],
  LINK_INTO_NEW: ["../components/widgets/LinkAccountForm.tsx"],
  BROKER_UNAVAILABLE: ["../components/widgets/PortfolioWidget.tsx"],
  ACCOUNTS_LINK_ACCOUNT: ["../components/accounts/AccountsList.tsx", "../components/accounts/LinkAccountPanel.tsx"],
  IMPORT_A_STATEMENT: ["../components/accounts/StatementImport.tsx"],
  IMPORT: ["../components/accounts/StatementImport.tsx"],
  IMPORT_POSITIONS_CSV: ["../components/accounts/AccountsList.tsx", "../components/accounts/PositionsImportPanel.tsx"],
  POSITIONS_FILE: ["../components/accounts/PositionsImportPanel.tsx"],
  APPLY: ["../components/accounts/PositionsImportPanel.tsx"],
  SAVE: ["../components/settings/PanelFoot.tsx"],
  CHECK: ["../components/settings/BrokerPluginPanel.tsx", "../components/plugins/PluginPane.tsx"],
  LLM_PROVIDER: ["settingsForm.ts"],
  LLM_MODEL: ["settingsForm.ts"],
  FALLBACK_PROVIDER: ["settingsForm.ts"],
  TEST_CONNECTION: ["../components/settings/DraftPanel.tsx", "../components/settings/TestConnection.tsx"],
  SIGN_IN_WITH_CHATGPT: ["../components/settings/ChatGptSignInView.tsx"],
  PLUGIN_ON: ["../components/plugins/PluginPane.tsx"],
  TRADE_GRANT: ["../components/settings/BrokerPluginPanel.tsx"],
  TRADING_SWITCH_ON: ["settingsForm.ts"],
  TRADING_SWITCH_OFF: ["settingsForm.ts"],
  ADD_A_PASSKEY: ["../components/settings/PasskeySettings.tsx"],
  CHANGE_PASSWORD: ["../components/settings/SignInSettings.tsx"],
  SIGN_OUT_OTHER_SESSIONS: ["../components/settings/SignInSettings.tsx"],
  MAKE_API_TOKEN: ["../components/settings/ApiTokenSettings.tsx"],
  REVOKE: ["../components/settings/ApiTokenSettings.tsx"],
  MAKE_AN_INVITE_LINK: ["../components/settings/UsersSettings.tsx"],
  RESET_PASSWORD: ["../components/settings/UsersSettings.tsx"],
  DELETE_USER: ["../components/settings/UsersSettings.tsx"],
  MAKE_ADMIN: ["../components/settings/UsersSettings.tsx"],
  REMOVE_ADMIN: ["../components/settings/UsersSettings.tsx"],
};

const read = (path: string) => readFileSync(fileURLToPath(new URL(path, import.meta.url)), "utf8");

describe("App Help's labels", () => {
  it("says where each label is shown", () => {
    expect(Object.keys(RENDERED_BY).sort()).toEqual(Object.keys(APP_LABELS).sort());
  });

  it.each(Object.entries(RENDERED_BY))("%s is rendered from APP_LABELS where it is shown", (label, files) => {
    for (const file of files) {
      const source = read(file);
      expect(source, file).toContain(`APP_LABELS.${label}`);
      // And not typed in again beside it, as a JSX text or a string.
      const words = APP_LABELS[label as AppLabelId];
      expect(source, file).not.toMatch(new RegExp(String.raw`(>\s*|"|')${words.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}(\s*<|"|')`));
    }
  });
});
