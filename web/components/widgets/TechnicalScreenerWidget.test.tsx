// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import type { SavedScreen, SavedScreenResult, ScreenResult } from "../../lib/screener";
import { useTerminal } from "../../store/terminal";
import TechnicalScreenerWidget from "./TechnicalScreenerWidget";

// The Technical Screener (#202): a condition list run on the server over a Watchlist or the S&P
// 500 on 1D bars, its matches listed with each condition's values, a row setting the active symbol.

const SMA_INFO = {
  key: "sma",
  name: "Simple Moving Average",
  shortName: "SMA",
  placement: "price",
  parameters: [{ key: "length", label: "Length", type: "integer", default: 20, min: 1, max: 1000 }],
  outputs: [{ key: "sma", label: "SMA", kind: "line", color: "#ffd966" }],
};
const WATCHLISTS = [
  { id: 1, name: "Watchlist", symbols: ["AAPL", "MSFT"] },
  { id: 2, name: "Tech", symbols: ["NVDA", "AMD", "TSM"] },
];
const LAST = Date.parse("2026-12-30T00:00:00Z") / 1000;
const sma200 = { indicator: "sma", params: { length: 200 }, output: "sma" };
const RESULT: ScreenResult = {
  universe: { kind: "watchlist", watchlistId: 2, name: "Tech", symbols: 3 },
  conditions: [
    { condition: "greater-than", price: 0, target: { kind: "indicator", of: "price", against: sma200 }, indicator: { of: null, against: "SMA 200", paused: null } },
    { condition: "less-than", price: 500 },
  ],
  interval: "1D",
  ranAt: "2026-12-30T22:00:00.000Z",
  timedOut: false,
  timeBoundMs: 90_000,
  matches: [{ symbol: "NVDA", barTime: LAST, values: [{ value: 140.5, level: 120.25, met: true }, { value: 140.5, level: 500, met: true }] }],
  missing: [{ symbol: "TSM", reason: "Condition 1: too little history for SMA 200" }],
  counts: { symbols: 3, matched: 1, notMatched: 1, missing: 1 },
};

const SAVED: SavedScreen = {
  id: "s-1",
  name: "Tech uptrend",
  screen: { universe: { kind: "watchlist", watchlistId: 2 }, conditions: [{ condition: "less-than", price: 500 }] },
  runAfterClose: true,
  createdAt: "2026-12-29T00:00:00.000Z",
  updatedAt: "2026-12-29T00:00:00.000Z",
  lastRun: { date: "2026-12-30", ranAt: "2026-12-30T22:00:00.000Z", matched: 1, newMatches: 1 },
};
const LAST_RUN: SavedScreenResult = { ...RESULT, date: "2026-12-30", newMatches: ["NVDA"], matching: ["NVDA"] };

let runs: unknown[];
let saves: Array<{ method: string; url: string; body: unknown }>;
let savedScreens: SavedScreen[];
let answer: () => Response;
const fetchMock = vi.fn(async (url: string, init?: RequestInit) => {
  if (url === "/api/watchlists") return new Response(JSON.stringify({ watchlists: WATCHLISTS }));
  if (url === "/api/screens/saved" && !init?.method) return new Response(JSON.stringify({ screens: savedScreens }));
  if (url === "/api/screens/saved/s-1/results") return new Response(JSON.stringify({ result: LAST_RUN }));
  if (url.startsWith("/api/screens/saved") && init?.method) {
    const body = init.body ? JSON.parse(String(init.body)) : undefined;
    saves.push({ method: init.method, url, body });
    if (init.method === "DELETE") return new Response(null, { status: 204 });
    const kept = { ...SAVED, id: "s-2", ...body, lastRun: null };
    if (init.method === "POST") savedScreens = [...savedScreens, kept];
    return new Response(JSON.stringify({ screen: kept }), { status: init.method === "POST" ? 201 : 200 });
  }
  if (url === "/api/indicators") return new Response(JSON.stringify({ indicators: [SMA_INFO] }));
  if (url === "/api/screens/run" && init?.method === "POST") {
    runs.push(JSON.parse(String(init.body)));
    return answer();
  }
  return new Response("{}", { status: 404 });
});

function show() {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return render(
    <QueryClientProvider client={client}>
      <TechnicalScreenerWidget />
    </QueryClientProvider>
  );
}

beforeEach(() => {
  vi.stubGlobal("fetch", fetchMock);
  runs = [];
  saves = [];
  savedScreens = [];
  answer = () => new Response(JSON.stringify(RESULT));
  useTerminal.setState({ activeSymbol: "AAPL" });
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

describe("TechnicalScreenerWidget", () => {
  it("runs the price above its SMA 200 over a Watchlist, with another condition added, and lists what matches", async () => {
    show();
    const universe = screen.getByLabelText("Universe");
    await screen.findByRole("option", { name: "Tech (3)" });
    fireEvent.change(universe, { target: { value: "watchlist:2" } });
    fireEvent.click(screen.getByRole("button", { name: "+ Price condition" }));
    const second = screen.getByRole("group", { name: "Condition 2" });
    fireEvent.change(within(second).getByRole("combobox"), { target: { value: "less-than" } });
    fireEvent.change(within(second).getByLabelText("Price"), { target: { value: "500" } });
    fireEvent.click(screen.getByRole("button", { name: "Run" }));

    await waitFor(() => expect(runs).toHaveLength(1));
    expect(runs[0]).toEqual({
      screen: {
        universe: { kind: "watchlist", watchlistId: 2 },
        conditions: [
          { condition: "greater-than", price: 0, target: { kind: "indicator", of: "price", against: sma200 } },
          { condition: "less-than", price: 500 },
        ],
      },
    });
    expect((await screen.findByRole("status")).textContent).toBe("1 of 3 on Tech match · 1 with missing history · 1D bar of 30 Dec 2026");
    const table = screen.getByRole("table");
    expect(within(table).getAllByRole("columnheader").map((th) => th.textContent)).toEqual(["Sym", "1D bar", "Price greater than SMA 200", "Price less than 500.00"]);
    const row = within(table).getByRole("row", { name: /NVDA/ });
    expect(row.textContent).toBe("NVDA30 Dec 2026140.50 vs 120.25140.50 vs 500.00");
    expect(screen.getByText("1 symbol with missing history")).toBeTruthy();
    expect(screen.getByText("Condition 1: too little history for SMA 200")).toBeTruthy();

    fireEvent.click(row);
    expect(useTerminal.getState().activeSymbol).toBe("NVDA");
  });

  it("runs over the S&P 500 by default, and says why a run was refused", async () => {
    answer = () => new Response(JSON.stringify({ error: "It can't run now: the example Plugin is switched off." }), { status: 409 });
    show();
    await screen.findAllByRole("option", { name: "SMA" });
    fireEvent.click(screen.getByRole("button", { name: "Run" }));
    expect((await screen.findByRole("alert")).textContent).toBe("It can't run now: the example Plugin is switched off.");
    expect(runs[0]).toMatchObject({ screen: { universe: { kind: "sp500" } } });
  });

  it("won't run a condition with no price", async () => {
    show();
    fireEvent.click(screen.getByRole("button", { name: "+ Price condition" }));
    expect((screen.getByRole("button", { name: "Run" }) as HTMLButtonElement).disabled).toBe(true);
    expect(screen.getByRole("alert").textContent).toBe("Condition 2: Enter a price above 0.");
  });

  it("saves a screen by name, set to run after each close", async () => {
    show();
    await screen.findAllByRole("option", { name: "SMA" });
    const save = screen.getByRole("button", { name: "Save" }) as HTMLButtonElement;
    expect(save.disabled).toBe(true);
    fireEvent.change(screen.getByLabelText("Screen name"), { target: { value: "Uptrend" } });
    fireEvent.click(save);
    await waitFor(() => expect(saves).toHaveLength(1));
    expect(saves[0]).toEqual({
      method: "POST",
      url: "/api/screens/saved",
      body: { name: "Uptrend", runAfterClose: true, screen: { universe: { kind: "sp500" }, conditions: [{ condition: "greater-than", price: 0, target: { kind: "indicator", of: "price", against: sma200 } }] } },
    });
    // It is opened: saving again saves its changes.
    expect(await screen.findByRole("button", { name: "Save changes" })).toBeTruthy();
    expect((screen.getByLabelText("Saved screen") as HTMLSelectElement).value).toBe("s-2");
  });

  it("opens a saved screen in the form with its last run after the close, its new matches marked", async () => {
    savedScreens = [SAVED];
    show();
    await screen.findByRole("option", { name: "Tech uptrend" });
    fireEvent.change(screen.getByLabelText("Saved screen"), { target: { value: "s-1" } });
    expect((await screen.findByRole("status")).textContent).toBe("Run after the close of 30 Dec 2026: 1 of 3 on Tech match · 1 new · 1 with missing history · 1D bar of 30 Dec 2026");
    expect(within(screen.getByRole("table")).getByRole("row", { name: /NVDA/ }).textContent).toMatch(/^NVDA NEW/);
    expect((screen.getByLabelText("Screen name") as HTMLInputElement).value).toBe("Tech uptrend");
    await waitFor(() => expect((screen.getByLabelText("Universe") as HTMLSelectElement).value).toBe("watchlist:2"));

    fireEvent.click(screen.getByRole("button", { name: "Delete" }));
    await waitFor(() => expect(saves).toEqual([{ method: "DELETE", url: "/api/screens/saved/s-1", body: undefined }]));
  });
});
