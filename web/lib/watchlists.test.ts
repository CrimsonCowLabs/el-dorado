import { describe, expect, it } from "vitest";
import type { WidgetInstance } from "../store/terminal";
import { chosenWatchlist, everyWatchlistSymbol, movedWatchlistIds, paletteWatchlistId, widgetWatchlistId, type Watchlist } from "./watchlists";

// #196: a User's Watchlists, kept on the server; each Watchlist widget remembers its list in its
// Workspace entry's state.

const MAIN: Watchlist = { id: 4, name: "Watchlist", symbols: ["AAPL", "SPY"] };
const TECH: Watchlist = { id: 9, name: "Tech", symbols: ["NVDA", "AAPL"] };
const lists = [MAIN, TECH];
const widget = (id: string, type: string, state?: Record<string, unknown>): WidgetInstance => ({ id, type, link: null, ...(state && { state }) });

describe("a Watchlist widget's list", () => {
  it("is the one its state names", () => {
    expect(widgetWatchlistId(widget("w", "watchlist", { watchlistId: 9 }))).toBe(9);
    expect(chosenWatchlist(lists, 9)).toBe(TECH);
  });

  it("is the User's first when it names none, or one since deleted", () => {
    expect(widgetWatchlistId(widget("w", "watchlist"))).toBeUndefined();
    expect(widgetWatchlistId(widget("w", "watchlist", { watchlistId: "9" }))).toBeUndefined();
    expect(chosenWatchlist(lists, undefined)).toBe(MAIN);
    expect(chosenWatchlist(lists, 123)).toBe(MAIN);
    expect(chosenWatchlist([], 9)).toBeUndefined();
  });
});

describe("the Command Palette's Watchlist", () => {
  it("is the list the Workspace's first Watchlist widget shows", () => {
    const widgets = [widget("c", "chart"), widget("a", "watchlist", { watchlistId: 9 }), widget("b", "watchlist", { watchlistId: 4 })];
    expect(paletteWatchlistId(widgets, lists)).toBe(9);
  });

  it("is the User's first with no Watchlist widget", () => {
    expect(paletteWatchlistId([widget("c", "chart")], lists)).toBe(4);
    expect(paletteWatchlistId([], [])).toBeUndefined();
  });
});

describe("reordering", () => {
  it("moves a list one place up or down, and nowhere past either end", () => {
    const three = [...lists, { id: 12, name: "C", symbols: [] }];
    expect(movedWatchlistIds(three, 9, -1)).toEqual([9, 4, 12]);
    expect(movedWatchlistIds(three, 9, 1)).toEqual([4, 12, 9]);
    expect(movedWatchlistIds(three, 4, -1)).toBeNull();
    expect(movedWatchlistIds(three, 12, 1)).toBeNull();
  });
});

it("every symbol on any of the User's lists, each once, in list order", () => {
  expect(everyWatchlistSymbol(lists)).toEqual(["AAPL", "SPY", "NVDA"]);
});
