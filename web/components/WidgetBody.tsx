"use client";

import { pluginWidgetInstance } from "../lib/linkGroups";
import { pluginWidgetState, type DisabledPlugins } from "../lib/pluginAvailability";
import { isSpreadSymbol } from "../lib/symbol";
import { getWidget } from "../lib/widgetRegistry";
import { useWidgetSymbol, type WidgetInstance } from "../store/terminal";

const UNKNOWN_TITLE = "Unknown widget";

/** Panel title for a widget type, falling back for types nothing registered. */
export function widgetTitle(type: string): string {
  return getWidget(type)?.title ?? UNKNOWN_TITLE;
}

/**
 * Renders a widget from the registry. A persisted workspace can outlive the widget types
 * it was saved with (a plugin dropped from the build, eodgooch/OpenTerminal#145), so an unregistered type gets
 * a placeholder naming it instead of crashing the grid. The panel's own remove button
 * still works, so the user can clear it out.
 *
 * A switched-off Plugin's widget (ADR-0010, eodgooch/OpenTerminal#176) keeps its panel but shows a placeholder
 * instead of running, and so does one whose Plugin isn't known to be on yet, so it never
 * calls a route that may answer 404.
 *
 * A Spread (#210) is a chart's alone: a symbol-aware widget other than a chart, shown one by its
 * link group, says it takes a single symbol rather than asking for the Spread's news, options or
 * quote. A Spread isn't tradeable.
 */
export default function WidgetBody({ widget, disabledPlugins }: { widget: WidgetInstance; disabledPlugins: DisabledPlugins }) {
  const def = getWidget(widget.type);
  const symbol = useWidgetSymbol(widget);
  if (!def) {
    return (
      <div className="p-2 dim">
        {UNKNOWN_TITLE}: no widget type &quot;{widget.type}&quot; is registered. Remove this panel with ✕.
      </div>
    );
  }
  const availability = pluginWidgetState(def, disabledPlugins);
  if (availability === "pending") return null;
  if (availability === "disabled") {
    return (
      <div className="p-2 dim">
        This add-on is disabled. Turn it on from the Plugins page and reload, or remove this panel with ✕.
      </div>
    );
  }
  if (def.symbolAware && widget.type !== "chart" && isSpreadSymbol(symbol)) {
    return (
      <div className="p-2 dim">
        {symbol} is a spread, which only a chart shows. {def.title} takes a single symbol: click this panel&apos;s ticker to
        give it its own.
      </div>
    );
  }
  const Component = def.component;
  // A Plugin's widget is given the Plugin API's instance, which knows no link groups (#167).
  return <Component widget={def.pluginId ? (pluginWidgetInstance(widget, symbol) as WidgetInstance) : widget} />;
}
