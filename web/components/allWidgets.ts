// Registers every widget: the core's built-ins first, then each configured plugin's (ADR-0008,
// #145). Imported for its side effect by every module that reads the widget registry
// (Workspace, Sidebar, Terminal), so all widgets are in place before any of them render.
//
// generated/webPlugins.ts is written at build time by scripts/generate-plugin-entries.mjs
// from openterminal.config.json; with no plugins configured it lists none and this adds
// nothing beyond the built-ins.

import "./builtinWidgets";
import { webPlugins } from "../generated/webPlugins";
import { registerWebPlugins } from "../lib/pluginLoader";
import { getWidget, registerWidget } from "../lib/widgetRegistry";

registerWebPlugins(webPlugins, { registerWidget, getWidget, log: (line) => console.error(line) });
