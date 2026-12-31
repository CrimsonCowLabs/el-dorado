import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { newDrawing, type Drawing } from "./drawings";
import { useDrawingsStore } from "./drawingsStore";
import { drawingIdsOf, newLineAlertInput, type PriceAlertInput } from "./priceAlerts";

// #160: the page's copy of the User's Drawings, saved to and refreshed from /api/drawings, here a
// fake server that keeps what it is sent.

let server: Map<string, Drawing>;
/** The server's Price Alerts (#166), by id: a deleted Drawing's go with it, or with ?alerts=keep
 * are kept on the price, as server/src/routes/drawings.ts does. */
let alerts: Map<string, PriceAlertInput>;
let alertIds: number;
let refuseAlerts: boolean;
let failing: boolean;
const calls: string[] = [];

const fetchMock = vi.fn(async (url: string, init?: RequestInit) => {
  const method = init?.method ?? "GET";
  calls.push(`${method} ${url}`);
  if (failing) return new Response(JSON.stringify({ error: "down" }), { status: 503 });
  const u = new URL(url, "http://x");
  if (u.pathname === "/api/alerts" && method === "POST") {
    const { alert } = JSON.parse(String(init?.body));
    if (refuseAlerts || !drawingIdsOf(alert).every((id) => server.has(id))) return new Response(JSON.stringify({ error: "no such line" }), { status: 400 });
    const id = `a-${++alertIds}`;
    alerts.set(id, alert);
    return new Response(JSON.stringify({ alert: { ...alert, id } }), { status: 201 });
  }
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
  for (const [alertId, a] of alerts) {
    if (!drawingIdsOf(a).includes(id)) continue;
    if (u.searchParams.get("alerts") === "keep") alerts.set(alertId, { ...a, conditions: a.conditions.map(({ condition, price }) => ({ condition, price })) });
    else alerts.delete(alertId);
  }
  return new Response(null, { status: 204 });
});

const store = () => useDrawingsStore.getState();
const shown = (symbol = "AAPL") => store().bySymbol[symbol]?.drawings ?? [];
const settled = () => vi.waitFor(() => expect(Object.keys(store().pending)).toEqual([]));
const hline = (price: number, symbol = "AAPL") => newDrawing(symbol, "hline", [{ time: 1_765_375_200, price }]);

beforeEach(() => {
  server = new Map();
  alerts = new Map();
  alertIds = 0;
  refuseAlerts = false;
  failing = false;
  calls.length = 0;
  vi.stubGlobal("fetch", fetchMock);
  useDrawingsStore.setState({ bySymbol: {}, pending: {}, saveError: null, alertError: null, alertsVersion: 0 });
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

describe("a Drawing's Price Alerts through delete, undo and redo (#166)", () => {
  const trend = () => newDrawing("AAPL", "trend", [{ time: 1_765_375_200, price: 100 }, { time: 1_765_461_600, price: 110 }]);
  const onLine = () => [...alerts.values()].filter((a) => drawingIdsOf(a).length > 0);
  const alertsOn = (id: string) => [...alerts.values()].filter((a) => drawingIdsOf(a).includes(id));
  /** Places the Drawing and puts an alert on it. */
  async function withAlert() {
    const d = trend();
    store().edit("AAPL", { before: null, after: d });
    await settled();
    alerts.set("a-0", { ...newLineAlertInput(d, "1D"), note: "Breakout" });
    return d;
  }

  it("deletes them with the Drawing, makes them again on undo and deletes them again on redo", async () => {
    const d = await withAlert();
    store().edit("AAPL", { before: d, after: null, alerts: alertsOn(d.id) });
    await settled();
    expect(alerts.size).toBe(0);
    expect(store().alertsVersion).toBe(1);

    store().undo("AAPL", alertsOn);
    await vi.waitFor(() => expect(onLine()).toHaveLength(1));
    expect(onLine()[0]).toMatchObject({ note: "Breakout", conditions: [{ target: { kind: "drawing", drawingId: d.id } }] });
    // Made after the Drawing was saved back, so the server took it.
    expect(calls.findIndex((c) => c === "POST /api/alerts")).toBeGreaterThan(calls.lastIndexOf(`PUT /api/drawings/${d.id}`));

    store().redo("AAPL", alertsOn);
    await settled();
    expect(alerts.size).toBe(0);
    store().undo("AAPL", alertsOn);
    await vi.waitFor(() => expect(onLine()).toHaveLength(1));
  });

  it("loses none to a quick undo and redo, before the page has heard the alerts were made again", async () => {
    const d = await withAlert();
    store().edit("AAPL", { before: d, after: null, alerts: alertsOn(d.id) });
    await settled();
    const stale = () => [];
    store().undo("AAPL", stale);
    store().redo("AAPL", stale);
    await settled();
    expect(server.has(d.id)).toBe(false);
    store().undo("AAPL", stale);
    await vi.waitFor(() => expect(onLine()).toEqual([expect.objectContaining({ note: "Breakout" })]));
  });

  it("waits for a Drawing just placed to be saved before an alert goes on it", async () => {
    failing = true;
    const d = trend();
    store().edit("AAPL", { before: null, after: d });
    let ready = false;
    const waiting = store().whenSaved(d.id).then(() => (ready = true));
    await new Promise((r) => setTimeout(r, 20));
    expect(ready).toBe(false);
    failing = false;
    await store().flush();
    await waiting;
    expect(server.has(d.id)).toBe(true);
  });

  it("keeps them on the price when the delete says so, and an undo leaves them there", async () => {
    const d = await withAlert();
    store().edit("AAPL", { before: d, after: null, keepAlerts: true });
    await settled();
    expect(calls).toContain(`DELETE /api/drawings/${d.id}?alerts=keep`);
    expect([...alerts.values()]).toEqual([expect.objectContaining({ note: "Breakout", conditions: [{ condition: "crossing", price: expect.any(Number) }] })]);
    store().undo("AAPL", alertsOn);
    await settled();
    expect(server.has(d.id)).toBe(true);
    expect(alerts.size).toBe(1);
    expect(calls).not.toContain("POST /api/alerts");
  });

  it("makes them again when undoing a placing is redone", async () => {
    const d = await withAlert();
    store().undo("AAPL", alertsOn);
    await settled();
    expect(server.has(d.id)).toBe(false);
    expect(alerts.size).toBe(0);
    store().redo("AAPL", alertsOn);
    await vi.waitFor(() => expect(onLine()).toHaveLength(1));
  });

  it("makes nothing when the Drawing put back is deleted again before it is saved", async () => {
    const d = await withAlert();
    store().edit("AAPL", { before: d, after: null, alerts: alertsOn(d.id) });
    await settled();
    failing = true;
    store().undo("AAPL", alertsOn);
    store().edit("AAPL", { before: d, after: null });
    failing = false;
    await store().flush();
    await settled();
    expect(calls).not.toContain("POST /api/alerts");
    expect(alerts.size).toBe(0);
  });

  it("says so when an alert couldn't be made again", async () => {
    const d = await withAlert();
    store().edit("AAPL", { before: d, after: null, alerts: alertsOn(d.id) });
    await settled();
    refuseAlerts = true;
    store().undo("AAPL", alertsOn);
    await vi.waitFor(() => expect(store().alertError).toMatch(/Price Alert again: no such line/));
  });
});
