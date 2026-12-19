import { mkdtempSync, readdirSync, readFileSync, rmSync, statSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { account, answersFrom, book, stockOrder, stockQuote } from "../testing/fakeAccounts.js";
import { createOrderDesk } from "../testing/fakeOrders.js";
import { createFakeRobinhood } from "../testing/fakeRobinhood.js";
import { main } from "./cli.js";
import { MCP_URL, ProbeGuardError } from "./guard.js";
import { createOrderGuard } from "./orderGuard.js";

// The check script's order mode (#130), against the fake MCP server only. Its one live run is the
// maintainer's.

const MARGIN = "5RH98765432";
const MCP = "5RH12340987";
const RUN = ["order", "--place-real-order", "--port", "0"];

const tempDirs = [];
beforeEach(() => vi.useFakeTimers({ now: Date.parse("2026-12-21T15:00:00Z"), toFake: ["Date"] }));
afterEach(() => {
  vi.useRealTimers();
  for (const dir of tempDirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

function setup(desk = {}, over = {}) {
  const root = mkdtempSync(join(tmpdir(), "robinhood-order-"));
  tempDirs.push(root);
  const theDesk = createOrderDesk(desk);
  const held = book({
    accounts: [account({ account_number: MARGIN, is_default: true }), account({ account_number: MCP, agentic_allowed: true })],
    stockQuotes: [stockQuote("F", "12.34"), stockQuote("SPY", "600")],
    desk: theDesk,
    ...over,
  });
  const fake = createFakeRobinhood({ now: () => new Date(), answers: answersFrom(held) });
  const hooks = { before: (_tool) => {}, after: (_tool) => {}, stop: () => {}, released: false };
  const out = [];
  const deps = {
    root,
    fetch: async (input, init) => {
      const tool = String(input) === MCP_URL && typeof init?.body === "string" ? JSON.parse(init.body).params?.name : undefined;
      hooks.before(tool);
      const answer = await fake.fetch(input, init);
      hooks.after(tool);
      return answer;
    },
    now: () => new Date(),
    sleep: async (ms) => void vi.setSystemTime(Date.now() + ms),
    openBrowser: (url) => fake.browser(url),
    stdout: (line) => out.push(line),
    stderr: (line) => out.push(line),
    signInWaitMs: 5000,
    onSignals: (stop) => {
      hooks.stop = stop;
      return () => void (hooks.released = true);
    },
  };
  const calls = (name) => fake.log.toolCalls.filter((c) => c.name === name).map((c) => c.arguments);
  return { root, held, desk: theDesk, fake, hooks, calls, run: (args = RUN) => main(args, deps), said: () => out.join("\n") };
}
const lost = () => {
  throw new TypeError("socket hang up");
};

describe("order mode", () => {
  it.each([[["order"]], [["order", "--symbol", "F"]], [["order", "--place-real-order", "yes"]], [["check", "--place-real-order"]]])("does nothing for %j", async (args) => {
    const t = setup();
    expect(await t.run(args)).toBe(2);
    expect(t.fake.log.toolCalls).toEqual([]);
    expect(t.fake.log.registrations).toEqual([]);
  });

  it("buys one share far below the market in the MCP account, cancels it, and confirms the cancel", async () => {
    const t = setup();
    expect(await t.run()).toBe(0);
    const order = { account_number: MCP, symbol: "F", side: "buy", type: "limit", quantity: "1", limit_price: "8.63", time_in_force: "gfd", market_hours: "regular_hours" };
    expect(t.calls("review_equity_order")).toEqual([order]);
    expect(t.calls("place_equity_order")).toEqual([{ ...order, ref_id: expect.stringMatching(/^[0-9a-f-]{36}$/) }]);
    expect(t.calls("cancel_equity_order")).toEqual([{ account_number: MCP, order_id: "order-1" }]);
    expect(t.held.stockOrders[MCP][0].state).toBe("cancelled");
    expect(t.said()).toContain("Confirmed: the order order-1 is cancelled.");
    expect(t.said()).not.toContain(MCP);
    expect(t.hooks.released).toBe(true);
    const dir = join(t.root, "data", "probe", "robinhood", "order");
    const [file] = readdirSync(dir);
    expect(statSync(join(dir, file)).mode & 0o777).toBe(0o600);
    expect(readFileSync(join(dir, file), "utf8")).not.toMatch(/fake-(refresh|access)/);
  });

  it("sends nothing for a stock too dear, without a price, or with no single MCP account", async () => {
    const dear = setup();
    expect(await dear.run([...RUN, "--symbol", "SPY"])).toBe(1);
    const unpriced = setup();
    expect(await unpriced.run([...RUN, "--symbol", "NOPE"])).toBe(1);
    const none = setup({}, { accounts: [account({ account_number: MARGIN })] });
    expect(await none.run()).toBe(1);
    for (const t of [dear, unpriced, none]) {
      expect(t.calls("place_equity_order")).toEqual([]);
      expect(t.said()).toContain("Nothing was sent.");
    }
  });

  it("finds and cancels the order after its answer was lost, never sending it again, and leaves others alone", async () => {
    const mine = stockOrder("mine", { symbol: "F", state: "confirmed", agent_initiated: true, quantity: "1", price: "8.63", created_at: "2026-12-21T14:00:00Z" });
    const t = setup({}, { stockOrders: { [MCP]: [mine] } });
    t.hooks.after = (tool) => tool === "place_equity_order" && lost();
    expect(await t.run()).toBe(0);
    expect(t.calls("place_equity_order")).toHaveLength(1);
    expect(t.calls("cancel_equity_order")).toEqual([{ account_number: MCP, order_id: "order-1" }]);
    expect(mine.state).toBe("confirmed");
  });

  it("says loudly that it can't tell when the answer was lost and no order turns up", async () => {
    const t = setup();
    t.hooks.before = (tool) => tool === "place_equity_order" && lost();
    expect(await t.run()).toBe(1);
    expect(t.said()).toContain("WARNING: COULDN'T CONFIRM THAT THE ORDER IS CANCELLED.");
  });

  it("says no order was placed when Robinhood turned it down", async () => {
    const t = setup({
      onPlace: () => {
        throw new Error("Not enough buying power.");
      },
    });
    expect(await t.run()).toBe(1);
    expect(t.said()).toContain("No order was placed");
    expect(t.calls("place_equity_order")).toHaveLength(1);
  });

  it("stays loud when Robinhood's error doesn't say why", async () => {
    const t = setup({
      onPlace: () => {
        throw new Error("request timed out");
      },
    });
    expect(await t.run()).toBe(1);
    expect(t.said()).toContain("WARNING: COULDN'T CONFIRM");
  });

  it("masks the account in an error before the order, and still writes the record", async () => {
    const t = setup();
    t.held.failing = (name) => (name === "review_equity_order" ? `bad ${MCP}` : undefined);
    expect(await t.run()).toBe(1);
    expect(t.said()).toContain("bad ••••0987");
    expect(t.said()).not.toContain(MCP);
    expect(readdirSync(join(t.root, "data", "probe", "robinhood", "order"))).toHaveLength(1);
    expect(t.calls("place_equity_order")).toEqual([]);
  });

  it("still cancels after Ctrl-C, and places nothing when it came first", async () => {
    const during = setup();
    during.hooks.before = (tool) => tool === "place_equity_order" && during.hooks.stop();
    expect(await during.run()).toBe(0);
    expect(during.held.stockOrders[MCP][0].state).toBe("cancelled");
    const first = setup();
    first.hooks.before = (tool) => tool === "review_equity_order" && first.hooks.stop();
    expect(await first.run()).toBe(1);
    expect(first.calls("place_equity_order")).toEqual([]);
  });

  it("asks again when the cancel fails, and warns when it never goes through", async () => {
    const t = setup();
    let failures = 1;
    t.held.failing = (name) => (name === "cancel_equity_order" && failures-- > 0 ? "try later" : undefined);
    expect(await t.run()).toBe(0);
    const never = setup();
    never.held.failing = (name) => (name === "cancel_equity_order" ? "try later" : undefined);
    expect(await never.run()).toBe(1);
    expect(never.said()).toContain("WARNING: COULDN'T CONFIRM");
    expect(never.calls("cancel_equity_order").length).toBeGreaterThan(2);
  });

  it("warns when the order filled before the cancel", async () => {
    const t = setup({ placedState: "filled" });
    expect(await t.run()).toBe(1);
    expect(t.said()).toContain("WARNING: THE ORDER FILLED.");
  });

  it("withdraws an order that waits for approval, and cancels one approved meanwhile", async () => {
    const t = setup({ approvals: true });
    expect(await t.run()).toBe(0);
    expect(t.calls("decline_trade_approval")).toEqual([{ account_number: MCP, approval_id: "approval-1" }]);
    expect(t.said()).toContain("withdrawn before it was placed");
    expect(t.desk.placedCount()).toBe(0);
    const raced = setup({ approvals: true });
    let once = true;
    raced.hooks.before = (tool) => {
      if (tool !== "decline_trade_approval" || !once) return;
      once = false;
      raced.desk.settle(raced.held, "approval-1", "APPROVED");
    };
    expect(await raced.run()).toBe(0);
    expect(raced.held.stockOrders[MCP][0].state).toBe("cancelled");
  });
});

describe("order mode's guard", () => {
  const order = { account_number: MCP, symbol: "F", side: "buy", type: "limit", quantity: "1", limit_price: "8.63", time_in_force: "gfd", market_hours: "regular_hours" };
  const accounts = [account({ account_number: MARGIN }), account({ account_number: MCP, agentic_allowed: true })];

  it.each([
    ["another account", { account_number: MARGIN }],
    ["a sell", { side: "sell" }],
    ["two shares", { quantity: "2" }],
    ["a market order", { type: "market" }],
    ["a price above the cap", { limit_price: "20.01" }],
    ["good-til-cancelled", { time_in_force: "gtc" }],
    ["extended hours", { market_hours: "extended_hours" }],
  ])("settles on no order for %s", (_what, over) => {
    expect(() => createOrderGuard().arm(accounts, { ...order, ...over }, "ref")).toThrow(ProbeGuardError);
  });

  it("lets only that order through, once, or again after a 401, and cancels only its own", async () => {
    let status = 401;
    const fetch = vi.fn(async () => new Response("{}", { status }));
    const guard = createOrderGuard();
    const send = (name, args) => guard.guardFetch(fetch)(MCP_URL, { method: "POST", body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/call", params: { name, arguments: args } }) });
    const placing = { ...order, ref_id: "ref" };
    await expect(send("place_equity_order", placing)).rejects.toThrow(ProbeGuardError);
    guard.arm(accounts, order, "ref");
    expect(() => guard.arm(accounts, order, "other")).toThrow(ProbeGuardError);
    for (const [name, args] of [
      ["place_equity_order", { ...placing, quantity: "2" }],
      ["place_equity_order", { ...placing, ref_id: "other" }],
      ["place_equity_order", order],
      ["place_option_order", placing],
      ["place_advanced_order", placing],
      ["cancel_equity_order", { account_number: MCP, order_id: "someone's" }],
      ["decline_trade_approval", { account_number: MCP, approval_id: "someone's" }],
      ["get_equity_orders", { account_number: MARGIN }],
    ]) {
      await expect(send(name, args)).rejects.toThrow(ProbeGuardError);
    }
    expect(fetch).not.toHaveBeenCalled();
    await send("place_equity_order", placing);
    status = 200;
    await send("place_equity_order", placing);
    await expect(send("place_equity_order", placing)).rejects.toThrow(/sent already/);
    guard.ownOrder("own");
    await send("cancel_equity_order", { account_number: MCP, order_id: "own" });
    expect(fetch).toHaveBeenCalledTimes(3);
  });
});
