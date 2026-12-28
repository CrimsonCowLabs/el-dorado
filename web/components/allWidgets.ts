// Registers every widget: the core's built-ins first, then each configured plugin's (ADR-0008,
// eodgooch/OpenTerminal#145), each plugin's Tour steps (eodgooch/OpenTerminal#178) and each plugin's page (ADR-0027, #146).
// Imported for its side effect by every module that reads the widget registry (Workspace, Sidebar,
// Terminal), so all are in place before any of them render. Every other page loads it after it
// first draws (PageFrame), for its TopBar's Plugin page tabs, and useWebPluginsLoaded says when.
//
// generated/webPlugins.ts is written at build time by scripts/generate-plugin-entries.mjs
// from eldorado.config.json; with no plugins configured it lists none and this adds
// nothing beyond the built-ins.

import "./builtinWidgets";
import { webPlugins } from "../generated/webPlugins";
import { registerWebPlugins } from "../lib/pluginLoader";
import { registerPluginPage } from "../lib/pluginPages";
import { registerPluginTourStep } from "../lib/pluginTourSteps";
import { getWidget, registerWidget } from "../lib/widgetRegistry";
import { useWebPluginsLoaded } from "./useShownPluginPages";

registerWebPlugins(webPlugins, {
  registerWidget,
  getWidget,
  registerTourStep: registerPluginTourStep,
  registerPage: registerPluginPage,
  log: (line) => console.error(line),
});
useWebPluginsLoaded.setState({ loaded: true });
