import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { newDrawing, type Drawing } from "./drawings";
import { useDrawingsStore } from "./drawingsStore";

// #160: the page's copy of the User's Drawings, saved to and refreshed from /api/drawings, here a
// fake server that keeps what it is sent.

let server: Map<string, Drawing>;
let failing: boolean;
const calls: string[] = [];

const fetchMock = vi.fn(async (url: string, init?: RequestInit) => {
  const method = init?.method ?? "GET";
  calls.push(`${method} ${url}`);
  if (failing) return new Response(JSON.stringify({ error: "down" }), { status: 503 });
  const u = new URL(url, "http://x");
  if (method === "GET") {
    const symbol = u.searchParams.get("symbol");
    return new Response(JSON.stringify({ drawings: [...server.values()].filter((d) => d.symbol === symbol) }));
  }
  const id = decodeURIComponent(u.pathname.split("/").at(-1)!);
  if (method === "PUT") {
    const { drawing } = JSON.parse(String(init?.body));
    server.set(id, drawing);
    return new Response(JSON.stringify({ drawing }));
  }
  if (!server.delete(id)) return new Response(JSON.stringify({ error: "no such Drawing" }), { status: 404 });
  return new Response(null, { status: 204 });
});

const store = () => useDrawingsStore.getState();
const shown = (symbol = "AAPL") => store().bySymbol[symbol]?.drawings ?? [];
const settled = () => vi.waitFor(() => expect(Object.keys(store().pending)).toEqual([]));
const hline = (price: number, symbol = "AAPL") => newDrawing(symbol, "hline", [{ time: 1_765_375_200, price }]);

beforeEach(() => {
  server = new Map();
  failing = false;
  calls.length = 0;
  vi.stubGlobal("fetch", fetchMock);
  useDrawingsStore.setState({ bySymbol: {}, pending: {}, saveError: null });
});
afterEach(() => vi.unstubAllGlobals());

describe("the Drawings store", () => {
  it("shows a placed Drawing at once and saves it to the server", async () => {
    const d = hline(100);
    store().edit("AAPL", { before: null, after: d });
    expect(shown()).toEqual([d]);
    await settled();
    expect(server.get(d.id)).toEqual(d);
  });

  it("saves a change in place and deletes a deleted Drawing", async () => {
    const d = hline(100);
    store().edit("AAPL", { before: null, after: d });
    await settled();
    const moved = { ...d, points: [{ ...d.points[0], price: 105 }] };
    store().edit("AAPL", { before: d, after: moved });
    await settled();
    expect(server.get(d.id)).toEqual(moved);

    store().edit("AAPL", { before: moved, after: null });
    expect(shown()).toEqual([]);
    await settled();
    expect(server.has(d.id)).toBe(false);
  });

  it("loads the server's Drawings on a symbol, another device's included, and only that symbol's", async () => {
    const aapl = hline(100);
    server.set(aapl.id, aapl);
    server.set("other", { ...hline(1, "MSFT"), id: "other" });
    await store().load("AAPL");
    expect(shown()).toEqual([aapl]);
    expect(store().bySymbol.AAPL.loaded).toBe(true);
  });

  it("keeps an unsaved edit over the server's copy on a refresh, and saves it later", async () => {
    const onServer = hline(100);
    server.set(onServer.id, onServer);
    await store().load("AAPL");
    failing = true;
    const moved = { ...onServer, points: [{ ...onServer.points[0], price: 120 }] };
    store().edit("AAPL", { before: onServer, after: moved });
    await vi.waitFor(() => expect(store().saveError).toBe("down"));
    expect(store().pending[onServer.id]).toBeDefined();

    failing = false;
    await store().load("AAPL");
    expect(shown()).toEqual([moved]);
    await store().flush();
    expect(server.get(onServer.id)).toEqual(moved);
    expect(store().saveError).toBeNull();
    expect(store().pending).toEqual({});
  });

  it("drops an edit the server refuses for good, shows the server's Drawings again and says why", async () => {
    const kept = hline(100);
    server.set(kept.id, kept);
    await store().load("AAPL");
    fetchMock.mockImplementationOnce(async () => new Response(JSON.stringify({ error: "A symbol keeps at most 500 Drawings." }), { status: 409 }));
    store().edit("AAPL", { before: null, after: hline(120) });
    await settled();
    await vi.waitFor(() => expect(shown()).toEqual([kept]));
    expect(store().saveError).toBe("A symbol keeps at most 500 Drawings.");
  });

  it("undoes and redoes placing, moving, restyling and deleting, saving each", async () => {
    const d = hline(100);
    const moved = { ...d, points: [{ ...d.points[0], price: 110 }] };
    const styled = { ...moved, style: { ...moved.style, color: "#f0706a" } };
    store().edit("AAPL", { before: null, after: d });
    store().edit("AAPL", { before: d, after: moved });
    store().edit("AAPL", { before: moved, after: styled });
    store().edit("AAPL", { before: styled, after: null });
    await settled();
    expect(server.size).toBe(0);

    expect(store().undo("AAPL")).toBe(true);
    await settled();
    expect(server.get(d.id)).toEqual(styled);
    store().undo("AAPL");
    await settled();
    expect(server.get(d.id)).toEqual(moved);
    store().undo("AAPL");
    store().undo("AAPL");
    await settled();
    expect(shown()).toEqual([]);
    expect(server.size).toBe(0);
    expect(store().undo("AAPL")).toBe(false);

    store().redo("AAPL");
    store().redo("AAPL");
    await settled();
    expect(server.get(d.id)).toEqual(moved);
    expect(shown()).toEqual([moved]);
  });

  it("keeps each symbol's undo its own", () => {
    store().edit("AAPL", { before: null, after: hline(1) });
    store().edit("MSFT", { before: null, after: hline(2, "MSFT") });
    store().undo("AAPL");
    expect(shown("AAPL")).toEqual([]);
    expect(shown("MSFT")).toHaveLength(1);
  });

  it("sends a Drawing's newest edit after one already on its way", async () => {
    const d = hline(100);
    store().edit("AAPL", { before: null, after: d });
    const moved = { ...d, points: [{ ...d.points[0], price: 130 }] };
    store().edit("AAPL", { before: d, after: moved });
    await settled();
    expect(server.get(d.id)).toEqual(moved);
  });
});

describe("a refresh overtaken by an edit", () => {
  it("is dropped, so the edit stays on screen", async () => {
    let answer!: (r: Response) => void;
    fetchMock.mockImplementationOnce(async () => new Promise<Response>((r) => (answer = r)));
    const loading = store().load("AAPL");
    const d = hline(100);
    store().edit("AAPL", { before: null, after: d });
    await settled();
    answer(new Response(JSON.stringify({ drawings: [] })));
    await loading;
    expect(shown()).toEqual([d]);
  });
});
