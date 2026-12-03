import { describe, expect, it } from "vitest";
import { renderToStaticMarkup } from "react-dom/server";
import WidgetBody, { widgetTitle } from "./WidgetBody";
import { registerWidget } from "../lib/widgetRegistry";
import type { WidgetInstance } from "../store/terminal";

// Issue #143: a persisted workspace can hold a widget whose type is no longer registered
// (a plugin was removed from the build, or a built-in was renamed). The workspace has to
// keep rendering, show which type is missing, and leave the panel's remove button usable,
// which it does as long as the body and title resolve without throwing.

// Registered into the app's real registry, since that's the one WidgetBody reads. The id
// is unique to this file so it can't collide with a built-in.
registerWidget({
  type: "test-widget-body-probe",
  title: "Probe",
  menuLabel: "PROBE",
  component: ({ widget }) => <span>probe for {widget.id}</span>,
  symbolAware: false,
  defaultSize: { w: 4, h: 4 },
});

describe("WidgetBody", () => {
  it("renders the registered component for a known type, passing the instance", () => {
    const widget: WidgetInstance = { id: "w-probe", type: "test-widget-body-probe", linked: false };
    expect(renderToStaticMarkup(<WidgetBody widget={widget} />)).toContain("probe for w-probe");
    expect(widgetTitle(widget.type)).toBe("Probe");
  });

  it("renders an unknown-widget placeholder naming the type instead of throwing", () => {
    const widget: WidgetInstance = { id: "w-gone", type: "removed-plugin-widget", linked: true };
    const html = renderToStaticMarkup(<WidgetBody widget={widget} />);
    expect(html).toContain("Unknown widget");
    expect(html).toContain("removed-plugin-widget");
    expect(widgetTitle(widget.type)).toBe("Unknown widget");
  });
});
