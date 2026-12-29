// The server's one Indicator registry (#162): the core's own Indicators from the start, each
// Plugin's added as its server entry loads (plugins/startup.ts), read by routes/indicators.ts.
import { registerCoreIndicators } from "./builtins.js";
import { createIndicatorRegistry } from "./registry.js";

export const indicatorRegistry = createIndicatorRegistry();
registerCoreIndicators(indicatorRegistry);
