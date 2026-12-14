import { describe, expect, it } from "vitest";
import { createWidgetRegistry, type WidgetDefinition } from "./widgetRegistry";

// Issue eodgooch/OpenTerminal#143: the registry replaces the hand-written widget union, render switch, title map
// and add-widget list. Each test builds its own registry so the module-level one the app
// registers its built-ins into (and that plugins will register into, eodgooch/OpenTerminal#145) stays untouched.

function def(type: string, overrides: Partial<WidgetDefinition> = {}): WidgetDefinition {
  return {
    type,
    title: `${type} title`,
    menuLabel: type.toUpperCase(),
    component: () => null,
    symbolAware: false,
    defaultSize: { w: 4, h: 4 },
    ...overrides,
  };
}

describe("createWidgetRegistry", () => {
  it("looks up a registered widget by its type id", () => {
    const registry = createWidgetRegistry();
    const quote = def("quote", { title: "Quote", symbolAware: true });
    registry.register(quote);
    expect(registry.get("quote")).toBe(quote);
  });

  it("returns undefined for a type nobody registered", () => {
    const registry = createWidgetRegistry();
    registry.register(def("quote"));
    expect(registry.get("no-such-widget")).toBeUndefined();
  });

  it("throws when the same type id is registered twice, naming the id", () => {
    const registry = createWidgetRegistry();
    registry.register(def("chart"));
    expect(() => registry.register(def("chart", { title: "Another chart" }))).toThrow(/"chart"/);
    // The first registration wins; the rejected one must not have replaced it.
    expect(registry.get("chart")?.title).toBe("chart title");
  });

  it("lists widgets in registration order, which is the add-widget menu's order", () => {
    const registry = createWidgetRegistry();
    registry.register(def("chart"));
    registry.register(def("quote"));
    registry.register(def("news"));
    expect(registry.list().map((d) => d.type)).toEqual(["chart", "quote", "news"]);
  });

  it("returns a list callers can't use to mutate the registry", () => {
    const registry = createWidgetRegistry();
    registry.register(def("chart"));
    (registry.list() as WidgetDefinition[]).push(def("smuggled"));
    expect(registry.list().map((d) => d.type)).toEqual(["chart"]);
  });
});
