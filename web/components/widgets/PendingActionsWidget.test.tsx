import { beforeEach, describe, expect, it, vi } from "vitest";
import { renderToStaticMarkup } from "react-dom/server";
import PendingActionsWidget, { PendingActionCard, type PendingAction } from "./PendingActionsWidget";

// What a Pending Action's card shows and sends to the confirm route, server-rendered with
// renderToStaticMarkup like PendingOrdersWidget.test.tsx. Each card's first mutation is its
// confirm, run here as a click would run it.
let mutations: Array<{ mutationFn: () => unknown }> = [];
const posted: Array<{ path: string; body: unknown }> = [];
let answers: Record<string, unknown> = {};
vi.mock("@tanstack/react-query", () => ({
  useQuery: (options: { queryKey: unknown[] }) => ({ data: answers[options.queryKey.join("/")], isLoading: false }),
  useMutation: (options: { mutationFn: () => unknown }) => {
    mutations.push(options);
    return { mutate: () => undefined, error: null, isPending: false };
  },
  useQueryClient: () => ({ invalidateQueries: () => undefined }),
}));
vi.mock("../../lib/api", () => ({
  apiGet: async () => undefined,
  apiPost: async (path: string, body: unknown) => {
    posted.push({ path, body });
    return {};
  },
}));

const pendingAction = (operation: PendingAction["operation"], payload: unknown): PendingAction => ({
  id: 9,
  portfolio_id: 1,
  operation,
  status: "pending",
  transaction_id: null,
  payload: JSON.stringify(payload),
  created_at: "2026-12-10 15:00:00",
  resolved_at: null,
});

async function confirm(pa: PendingAction) {
  const html = renderToStaticMarkup(<PendingActionCard pa={pa} pid={1} />);
  await mutations[0].mutationFn();
  return { html, body: posted.at(-1)?.body };
}

describe("PendingActionsWidget", () => {
  beforeEach(() => {
    mutations = [];
    posted.length = 0;
  });

  it("lists the fills the AI recorded from a broker screenshot, each with an UNDO", async () => {
    const now = new Date().toISOString().slice(0, 19).replace("T", " ");
    const recorded = {
      ...pendingAction("CLOSE_SPREAD", {
        spread_id: "spread-1", quantity: 10, price: 5.03, executed_at: "2026-12-11T13:17:08",
        symbol: "NVDA", option_type: "PUT", expiration: "2026-12-18", short_strike: 170, long_strike: 165,
      }),
      status: "applied" as const,
      created_at: now,
    };
    answers = { portfolios: [{ id: 1, name: "Main" }], "pending-actions/1": [], "pending-actions/1/applied": [recorded] };

    const html = renderToStaticMarkup(<PendingActionsWidget />);
    expect(html).toContain("RECORDED BY AI");
    expect(html).toMatch(/data-testid="recorded-fill"[^>]*><span[^>]*>Closed 10 NVDA PUT 170\/165 2026-12-18 @ 5.03 net debit/);
    expect(html).toContain("UNDO");

    await mutations[0].mutationFn();
    expect(posted.at(-1)?.path).toBe("/api/portfolios/1/pending-actions/9/undo");
  });
});

describe("PendingActionCard", () => {
  beforeEach(() => {
    mutations = [];
    posted.length = 0;
  });

  it("closes a Credit Spread at the one net debit proposed, and names the spread it closes", async () => {
    const { html, body } = await confirm(
      pendingAction("CLOSE_SPREAD", {
        spread_id: "spread-1", quantity: 10, price: 0.45, executed_at: "2026-12-10T15:00:00Z",
        symbol: "NVDA", option_type: "PUT", expiration: "2026-12-18", short_strike: 170, long_strike: 165,
      })
    );
    expect(html).toContain("CLOSE SPREAD");
    expect(html).toMatch(/data-testid="spread-close-spread"[^>]*>NVDA PUT 170\/165 2026-12-18/);
    expect(body).toEqual({ spread_id: "spread-1", quantity: 10, price: 0.45, executed_at: "2026-12-10T15:00:00Z" });
  });

  it("confirms an option Leg with the spread_id it was proposed with", async () => {
    const { body } = await confirm(
      pendingAction("ADD", {
        symbol: "NVDA", side: "BUY", quantity: 1, price: 1.2, executed_at: "2026-12-10T15:00:00Z",
        instrument_type: "OPTION", option_type: "PUT", strike: 170, expiration: "2026-12-18", spread_id: "spread-1",
      })
    );
    expect(body).toMatchObject({ strike: 170, spread_id: "spread-1" });
  });
});
