"use client";

import { getWidget } from "../lib/widgetRegistry";
import type { WidgetInstance } from "../store/terminal";

const UNKNOWN_TITLE = "Unknown widget";

/** Panel title for a widget type, falling back for types nothing registered. */
export function widgetTitle(type: string): string {
  return getWidget(type)?.title ?? UNKNOWN_TITLE;
}

/**
 * Renders a widget from the registry. A persisted workspace can outlive the widget types
 * it was saved with (a plugin dropped from the build, #145), so an unregistered type gets
 * a placeholder naming it instead of crashing the grid. The panel's own remove button
 * still works, so the user can clear it out.
 */
export default function WidgetBody({ widget }: { widget: WidgetInstance }) {
  const def = getWidget(widget.type);
  if (!def) {
    return (
      <div className="p-2 dim">
        {UNKNOWN_TITLE}: no widget type &quot;{widget.type}&quot; is registered. Remove this panel with ✕.
      </div>
    );
  }
  const Component = def.component;
  return <Component widget={widget} />;
}
