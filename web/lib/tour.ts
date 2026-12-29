// The Tour's steps (ADR-0010, "The Tour", eodgooch/OpenTerminal#175), kept free of React and driver.js. Each step
// points at a stable data-tour="…" attribute, never a CSS selector, so restyling the UI
// can't break the Tour.

/** The marker that records the Tour was finished or dismissed. */
export const TOUR_MARKER = "tour.completedAt";

export type TourStep = {
  /** Unique within the Tour. */
  id: string;
  /** The data-tour id the step points at. */
  target: string;
  title: string;
  body: string;
  /** The widget type "Add it now" adds when the target isn't on screen. Steps without one
   * (the Sidebar, the TopBar) are always on screen. */
  widget?: string;
  /** The feature needs an LLM Provider, so while none is configured the card says so and
   * links to Settings (the AI step). */
  needsLlmProvider?: boolean;
};

/** A Plugin's step (Plugin API 1.1.0, eodgooch/OpenTerminal#178), as the plugin loader hands it on: its id is
 * namespaced as `<plugin id>.<step id>`, and `widget` is the plugin's own widget, when it has
 * exactly one, for Add it now. */
export type LoadedPluginTourStep = TourStep & { pluginId: string };

/** The data-tour id Workspace gives each widget's panel. */
export function widgetTarget(type: string): string {
  return `widget-${type}`;
}

/** The selector that finds a step's target in the page. */
export function tourSelector(target: string): string {
  return `[data-tour="${target}"]`;
}

const BEFORE_EXTRA: TourStep[] = [
  {
    id: "sidebar",
    target: "sidebar",
    title: "Add widgets",
    body:
      "Click a widget here to add it to your workspace. The ⌥ keys next to some of them add one from anywhere (Alt+1 adds a chart). RESET LAYOUT at the bottom puts the workspace back to how it started.",
  },
  {
    id: "command-palette",
    target: "command-palette",
    title: "Command Palette",
    body:
      "Press Ctrl+K (⌘K on a Mac) to search for any ticker, company, ETF, crypto or index. Type a command such as Settings or Plugins to run it.",
  },
  {
    id: "chart",
    target: widgetTarget("chart"),
    title: "Chart",
    body:
      "Price history for the active symbol. Widgets in the amber link group (⛓ amber) follow the active symbol, so picking a symbol in the Command Palette or the Watchlist updates them all. Click ⛓ to put a widget in another colour's group, whose widgets share a symbol of their own, or in none.",
    widget: "chart",
  },
  {
    id: "watchlist",
    target: widgetTarget("watchlist"),
    title: "Watchlist",
    body: "The symbols you follow, with live prices. Click one to make it the active symbol.",
    widget: "watchlist",
  },
  {
    id: "portfolio",
    target: widgetTarget("portfolio"),
    title: "Portfolio",
    body: "Your positions and their profit and loss. Add a Transaction (a buy or a sell) to record a trade.",
    widget: "portfolio",
  },
  {
    id: "ai",
    target: widgetTarget("ai"),
    title: "AI Assistant",
    body: "Ask about a symbol, the market or your portfolio. The assistant can read the terminal's data for you.",
    widget: "ai",
    needsLlmProvider: true,
  },
];

const AFTER_EXTRA: TourStep[] = [
  {
    id: "topbar",
    target: "topbar",
    title: "The top bar",
    body:
      "The tabs at the left go between the Workspace, the Accounts page and Settings. The menu under your username at the right holds Plugins, this Tour (take it again at any time), the Command Palette and Sign out; on a narrow screen it holds the tabs too. The build version beside it tells you which version of El Dorado is running.",
  },
];

/** What one step shows, given the page as it is when the step is reached. */
export type TourCard = {
  title: string;
  body: string;
  /** The widget type the card's "Add it now" button adds, when it offers one. Only a card
   * whose target isn't on screen (shown centered) offers it. */
  addWidget?: string;
  /** Whether the card links to Settings (the AI step, while no LLM Provider is set). */
  openSettings: boolean;
};

/**
 * The card for `step`. The Tour never changes the workspace on its own: when a widget's
 * target isn't on screen, the card explains the feature and offers "Add it now", and only
 * that button adds the widget.
 */
export function tourCard(step: TourStep, page: { onScreen: boolean; aiConfigured: boolean }): TourCard {
  const openSettings = step.needsLlmProvider === true && !page.aiConfigured;
  let body = step.body;
  if (openSettings) body += " No LLM Provider is configured yet, so it won't answer until you choose one in Settings.";
  if (page.onScreen) return { title: step.title, body, openSettings };
  if (step.widget) body += " This widget isn't in your workspace right now: Add it now puts it there.";
  return { title: step.title, body, addWidget: step.widget, openSettings };
}

/**
 * Every step, in order: the built-ins, with `extra` steps (from eodgooch/OpenTerminal#178, Plugins' tour steps)
 * after the AI step and before the TopBar step, as ADR-0010 places them.
 */
export function tourSteps(extra: readonly TourStep[] = []): TourStep[] {
  return [...BEFORE_EXTRA, ...extra, ...AFTER_EXTRA];
}

/**
 * The Plugin steps the Tour runs: those of switched-on Plugins, in registration order. A
 * switched-off Plugin's steps are skipped, and so is every Plugin's while the page doesn't
 * yet know which are on (`disabled` undefined), the same as its widgets.
 */
export function pluginTourSteps(
  steps: readonly LoadedPluginTourStep[],
  disabled: ReadonlySet<string> | undefined
): LoadedPluginTourStep[] {
  if (!disabled) return [];
  return steps.filter((step) => !disabled.has(step.pluginId));
}

/**
 * Whether the user menu (in the TopBar) shows the "new tour steps" dot: some Plugin step the Tour would run
 * now hasn't been in a Tour the user took. Enabling a Plugin never starts the Tour itself.
 */
export function hasNewTourSteps(stepIds: readonly string[], seen: readonly string[]): boolean {
  return stepIds.some((id) => !seen.includes(id));
}

/** The steps seen after a Tour that ran `toured`: kept across Tours, so switching a Plugin
 * off and on again doesn't bring the dot back for steps already seen. */
export function withTourStepsSeen(seen: readonly string[], toured: readonly string[]): string[] {
  return [...new Set([...seen, ...toured])];
}
