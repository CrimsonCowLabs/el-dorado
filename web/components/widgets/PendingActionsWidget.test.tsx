import { beforeEach, describe, expect, it, vi } from "vitest";
import { renderToStaticMarkup } from "react-dom/server";
import PendingActionsWidget, { OTHERS_FREEZE_NOTE, PendingActionCard, SERVER_SETTING_NOTE, SettingProposalCard, type PendingAction, type SettingPendingAction } from "./PendingActionsWidget";

// What a Pending Action's card shows and sends to the confirm route, server-rendered with
// renderToStaticMarkup like PendingOrdersWidget.test.tsx. Each card's first mutation is its
// confirm, run here as a click would run it.
let mutations: Array<{ mutationFn: () => unknown }> = [];
const posted: Array<{ path: string; body: unknown }> = [];
let answers: Record<string, unknown> = {};
let mutationError: unknown = null;
vi.mock("@tanstack/react-query", () => ({
  useQuery: (options: { queryKey: unknown[] }) => ({ data: answers[options.queryKey.join("/")], isLoading: false }),
  useMutation: (options: { mutationFn: () => unknown }) => {
    mutations.push(options);
    return { mutate: () => undefined, error: mutationError, isPending: false };
  },
  useQueryClient: () => ({ invalidateQueries: () => undefined }),
}));
vi.mock("../../lib/api", () => ({
  ApiError: class ApiError extends Error {
    constructor(message: string, readonly status: number, readonly data: Record<string, unknown> = {}) {
      super(message);
    }
  },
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

// SET_SETTING (#222): one of the User's own Settings, no Portfolio's.
describe("SettingProposalCard", () => {
  beforeEach(() => {
    mutations = [];
    posted.length = 0;
  });

  const settingAction = (payload: unknown): SettingPendingAction => ({
    id: 12,
    operation: "SET_SETTING",
    status: "pending",
    payload: JSON.stringify(payload),
    created_at: "2026-12-31 10:00:00",
  });
  const tradingOff = {
    item: "trading-switch",
    itemName: "Trading Switch",
    link: "/settings/trading-switch",
    setting: "TRADING_ENABLED",
    label: "TRADING_ENABLED",
    from: "true",
    to: "false",
    choices: ["false"],
  };

  it("shows the item, linked, the old value and the new one, and confirms the value proposed", async () => {
    const html = renderToStaticMarkup(<SettingProposalCard pa={settingAction(tradingOff)} />);
    expect(html).toContain("SET SETTING");
    expect(html).toContain('href="/settings/trading-switch">Trading Switch</a>');
    expect(html).toMatch(/TRADING_ENABLED<\/span><span>true<\/span><span class="dim">→<\/span><span class="font-bold">false<\/span>/);
    expect(html).toContain("CONFIRM");
    expect(html).toContain("REJECT");
    await mutations[0].mutationFn();
    expect(posted.at(-1)).toEqual({ path: "/api/pending-actions/12/confirm", body: { value: "false" } });
    await mutations[1].mutationFn();
    expect(posted.at(-1)).toEqual({ path: "/api/pending-actions/12/reject", body: {} });
  });

  it("says why a confirm was refused, with a link to make the change on the settings item", async () => {
    const { ApiError } = await import("../../lib/api");
    mutationError = new ApiError("The assistant can't make this change (turning the Trading Switch on).", 409, {
      help: [{ id: "trading-switch-on", link: "/settings/trading-switch" }],
    });
    try {
      const html = renderToStaticMarkup(<SettingProposalCard pa={settingAction(tradingOff)} />);
      expect(html).toContain("The assistant can&#x27;t make this change (turning the Trading Switch on).");
      expect(html).toContain('href="/settings/trading-switch">Open Trading Switch to make the change yourself</a>');
    } finally {
      mutationError = null;
    }
  });

  it("says a Server Setting's change is every User's (#223), and a User's own isn't", () => {
    const sharedAi = { item: "shared-ai", itemName: "Shared AI", link: "/settings/shared-ai", setting: "SHARED_AI", label: "SHARED_AI", from: "false", to: "true", server: true };
    expect(renderToStaticMarkup(<SettingProposalCard pa={settingAction(sharedAi)} />)).toContain(SERVER_SETTING_NOTE);
    expect(renderToStaticMarkup(<SettingProposalCard pa={settingAction(tradingOff)} />)).not.toContain(SERVER_SETTING_NOTE);
  });

  it("lists the User's own Linked Portfolios that switching a Broker Plugin off freezes (#225), naming no one else's", () => {
    const off = {
      item: "plugins/tastytrade", itemName: "tastytrade Plugin", link: "/settings/plugins/tastytrade", setting: "enabled", label: "Switched on",
      from: "on", to: "off", choices: ["off"], server: true, freezes: [{ id: 3, name: "Tasty IRA", accountName: "5WX01234" }],
    };
    const html = renderToStaticMarkup(<SettingProposalCard pa={settingAction(off)} />);
    expect(html).toContain(SERVER_SETTING_NOTE);
    expect(html).toContain("Freezes at their last sync, taking no orders while it is off: Tasty IRA (5WX01234).");
    expect(html).toContain(OTHERS_FREEZE_NOTE);
    expect(html).toMatch(/Switched on<\/span><span>on<\/span><span class="dim">→<\/span><span class="font-bold">off<\/span>/);
    // With none of the User's own at it, it still says everyone else's freeze.
    const none = renderToStaticMarkup(<SettingProposalCard pa={settingAction({ ...off, freezes: [] })} />);
    expect(none).toContain("None of your Linked Portfolios are at it.");
    expect(none).toContain(OTHERS_FREEZE_NOTE);
    // Switching one on freezes nothing.
    const on = renderToStaticMarkup(<SettingProposalCard pa={settingAction({ ...off, from: "off", to: "on", choices: ["on"], freezes: undefined })} />);
    expect(on).not.toContain('data-testid="setting-proposal-freezes"');
  });

  it("can be edited when its Setting takes any value", () => {
    const html = renderToStaticMarkup(
      <SettingProposalCard pa={settingAction({ ...tradingOff, item: "alert-delivery", itemName: "Alert delivery", setting: "TELEGRAM_CHAT_ID", label: "TELEGRAM_CHAT_ID", from: null, to: "123", choices: undefined })} />
    );
    expect(html).toContain("(not set)");
    expect(html).toMatch(/<input[^>]*aria-label="New TELEGRAM_CHAT_ID"[^>]*value="123"/);
  });

  it("is listed in Pending Actions above the Portfolio's, even with none of those", () => {
    answers = { portfolios: [{ id: 1, name: "Main" }], "pending-actions/1": [], "pending-actions/1/applied": [], "pending-actions/settings": [settingAction(tradingOff)] };
    const html = renderToStaticMarkup(<PendingActionsWidget />);
    expect(html).toContain('data-testid="setting-proposal"');
    expect(html).not.toContain("No Pending Actions");
  });
});
