// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { usePathname } from "next/navigation";
import { useState } from "react";
import SettingsShell from "./SettingsShell";
import { usePanelActivity, usePanelBusy } from "./panelActivity";
import { useUnsavedEdits } from "./unsavedEdits";
import { UNSAVED_EDITS_QUESTION } from "../../lib/pluginsPage";
import { PLUGIN_SETTINGS_QUERY_KEY, type PluginView } from "../../lib/pluginSettings";
import { SETTINGS_QUERY_KEY } from "../../lib/settingsForm";
import { webSessionQuery } from "../../lib/useWebSession";

// The Settings page's frame (#51, ADR-0018), in the board look since #84: the TopBar (#52), a
// filter over one board of every item, a panel for the item the URL names, today's section URLs
// sent to their first item, and leaving an item or the page with unsaved edits asks first.

const router = vi.hoisted(() => ({ push: vi.fn(), replace: vi.fn() }));
vi.mock("next/navigation", () => ({ usePathname: vi.fn(), useRouter: () => router }));

// Each item's panel is its own (SettingsPanel.test.tsx, SettingsPanels.test.tsx); here a
// stand-in that names the item and reports unsaved edits when told to.
// It also says it is saving when told to, and its Finish save button ends the save as a
// successful one does (#87).
const panel = vi.hoisted(() => ({ unsaved: false, saving: false }));
vi.mock("./SettingsPanel", () => ({
  default: function Panel({ id }: { id: string }) {
    useUnsavedEdits(panel.unsaved);
    const [saving, setSaving] = useState(panel.saving);
    usePanelBusy(saving);
    const { saved } = usePanelActivity();
    return (
      <>
        <p>panel of {id}</p>
        <button
          type="button"
          onClick={() => {
            saved();
            setSaving(false);
          }}
        >
          Finish save
        </button>
      </>
    );
  },
}));

/** A fetch answer of 200 with this JSON body. */
const json = (body: unknown) => ({ ok: true, status: 200, json: async () => body }) as Response;

const plugin = (id: string): PluginView => ({
  id,
  name: id,
  description: "",
  enabled: true,
  source: "stored",
  editable: true,
  settings: [],
  needsSetup: false,
});

function renderAt(
  pathname: string,
  {
    unsaved = false,
    saving = false,
    role = "admin",
    plugins,
  }: { unsaved?: boolean; saving?: boolean; role?: "admin" | "user" | null; plugins?: PluginView[] } = {}
) {
  panel.unsaved = unsaved;
  panel.saving = saving;
  vi.mocked(usePathname).mockReturnValue(pathname);
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  // Who is signed in, as /auth/session says; left out, it never answers.
  if (role) client.setQueryData(webSessionQuery.queryKey, { signedIn: true, username: "ann", role });
  if (plugins) client.setQueryData(PLUGIN_SETTINGS_QUERY_KEY, { plugins });
  const rendered = render(
    <QueryClientProvider client={client}>
      <SettingsShell />
    </QueryClientProvider>
  );
  return { ...rendered, client };
}

const link = (name: string) => screen.getByRole("link", { name });
const rowGroup = (name: string) => screen.queryByRole("rowgroup", { name });
const rowNames = (name: string) => within(rowGroup(name)!).getAllByRole("link").map((a) => a.textContent);
/** Clicks a link; true when the navigation goes ahead (nothing prevented it). */
const click = (el: HTMLElement) => fireEvent.click(el, { button: 0 });

describe("SettingsShell", () => {
  let confirm: ReturnType<typeof vi.fn>;
  beforeEach(() => {
    confirm = vi.fn(() => false);
    vi.stubGlobal("confirm", confirm);
    // The board's and the TopBar's queries never answer here unless a test fills the cache.
    vi.stubGlobal("fetch", vi.fn(() => new Promise<Response>(() => {})));
  });
  afterEach(() => {
    cleanup();
    vi.unstubAllGlobals();
    vi.clearAllMocks();
  });

  it("draws the board in the board world under the TopBar (#52), each row a link to its item's URL", () => {
    const { container } = renderAt("/settings/llm-provider");
    expect(container.querySelector(".board-world")).toBeTruthy();
    expect(link("LLM Provider").getAttribute("href")).toBe("/settings/llm-provider");
    expect(link("Passkeys").getAttribute("href")).toBe("/settings/passkeys");
    expect(link("Trading Switch").getAttribute("href")).toBe("/settings/trading-switch");
    expect(link("Finnhub key").getAttribute("href")).toBe("/settings/finnhub");
    expect(link("Workspace").getAttribute("href")).toBe("/");
    expect(screen.getByText("panel of llm-provider")).toBeTruthy();
    expect(screen.getByRole("heading", { level: 2, name: "LLM Provider" })).toBeTruthy();
  });

  it("shows the first item's panel at /settings, its row marked", () => {
    renderAt("/settings");
    expect(screen.getByText("panel of llm-provider")).toBeTruthy();
    expect(link("LLM Provider").getAttribute("aria-current")).toBe("page");
    expect(link("Passkeys").getAttribute("aria-current")).toBeNull();
    expect(router.replace).not.toHaveBeenCalled();
  });

  it("groups the rows as Personal, then Server for an Admin (#64)", () => {
    renderAt("/settings/llm-provider", { plugins: [plugin("tastytrade")] });
    expect(rowNames("Personal")).toEqual([
      "LLM Provider",
      "LLM Provider advanced",
      "Trading Switch",
      "Passkeys",
      "Password",
      "Sessions",
      "API Tokens",
    ]);
    expect(rowNames("Server")).toEqual([
      "Finnhub key",
      "Market data order",
      "tastytrade",
      "License Key",
      "Sign-up",
      "Users",
      "Shared AI",
      "Bargo key",
    ]);
  });

  it("never shows a User who isn't an Admin a Server row (#64)", () => {
    renderAt("/settings/llm-provider", { role: "user", plugins: [plugin("tastytrade")] });
    expect(rowGroup("Personal")).toBeTruthy();
    expect(rowGroup("Server")).toBeNull();
    for (const name of ["Finnhub key", "Market data order", "tastytrade", "License Key", "Sign-up", "Users", "Shared AI", "Bargo key"]) {
      expect(screen.queryByRole("link", { name })).toBeNull();
    }
  });

  it("shows a User who isn't an Admin no Server panel at its URL, only that it's an Admin's (#64, #86)", () => {
    const urls = ["plugins/tastytrade", "license-key", "market-data-order", "sign-up", "users", "shared-ai", "bargo"];
    for (const url of urls) {
      renderAt(`/settings/${url}`, { role: "user", plugins: [plugin("tastytrade")] });
      expect(screen.queryByText(/panel of/), url).toBeNull();
      expect(screen.getByText("Only an Admin can see and change the server's settings."), url).toBeTruthy();
      cleanup();
    }
  });

  it("shows neither Server rows nor a Server panel until it's known whether the User is an Admin", () => {
    renderAt("/settings/shared-ai", { role: null });
    expect(rowGroup("Server")).toBeNull();
    expect(screen.queryByText(/panel of/)).toBeNull();
    expect(screen.queryByText(/Only an Admin/)).toBeNull();
    cleanup();
    renderAt("/settings/passkeys", { role: null });
    expect(screen.getByText("panel of passkeys")).toBeTruthy();
  });

  describe("today's section URLs", () => {
    it.each([
      ["/settings/ai", "/settings/llm-provider"],
      ["/settings/profile", "/settings/passkeys"],
      ["/settings/brokers", "/settings/trading-switch"],
      ["/settings/market-data", "/settings/finnhub"],
      ["/settings/advanced", "/settings/shared-ai"],
      ["/settings/plugins/market-data", "/settings/market-data-order"],
      ["/settings/plugins/license-key", "/settings/license-key"],
    ])("sends %s to its first item, %s", (from, to) => {
      renderAt(from);
      expect(router.replace).toHaveBeenCalledWith(to);
      // Nothing is drawn for the old URL in the meantime.
      expect(screen.queryByText(/panel of/)).toBeNull();
    });

    it("keeps /settings/users, the Users item's own URL", () => {
      renderAt("/settings/users");
      expect(router.replace).not.toHaveBeenCalled();
      expect(screen.getByText("panel of users")).toBeTruthy();
      expect(link("Users").getAttribute("aria-current")).toBe("page");
    });

    it("keeps /settings/plugins/<id>, marking that Plugin's row", () => {
      renderAt("/settings/plugins/tastytrade", { plugins: [plugin("tastytrade")] });
      expect(router.replace).not.toHaveBeenCalled();
      expect(screen.getByText("panel of plugins/tastytrade")).toBeTruthy();
      expect(link("tastytrade").getAttribute("aria-current")).toBe("page");
    });

    it("sends /settings/plugins to the first Plugin once the list is in, else the License Key", () => {
      renderAt("/settings/plugins");
      expect(router.replace).not.toHaveBeenCalled();
      cleanup();
      renderAt("/settings/plugins", { plugins: [plugin("finnhub-plus"), plugin("tastytrade")] });
      expect(router.replace).toHaveBeenCalledWith("/settings/plugins/finnhub-plus");
      cleanup();
      router.replace.mockClear();
      renderAt("/settings/plugins", { plugins: [] });
      expect(router.replace).toHaveBeenCalledWith("/settings/license-key");
    });
  });

  describe("unsaved edits", () => {
    it("opens another row without asking when nothing is unsaved", () => {
      renderAt("/settings/llm-provider");
      expect(click(link("Passkeys"))).toBe(true);
      expect(click(link("Workspace"))).toBe(true);
      expect(confirm).not.toHaveBeenCalled();
    });

    it("marks the row whose panel has unsaved edits, and no other (#85)", () => {
      renderAt("/settings/trading-switch", { unsaved: true });
      const row = (name: string) => link(name).closest("tr")!;
      expect(row("Trading Switch").hasAttribute("data-unsaved")).toBe(true);
      expect(within(row("Trading Switch")).getByText("Unsaved edits")).toBeTruthy();
      expect(row("LLM Provider").hasAttribute("data-unsaved")).toBe(false);
      cleanup();
      renderAt("/settings/trading-switch");
      expect(screen.queryByText("Unsaved edits")).toBeNull();
    });

    it("asks before another row with unsaved edits, and stays when the answer is no", () => {
      renderAt("/settings/llm-provider", { unsaved: true });
      expect(click(link("Finnhub key"))).toBe(false);
      expect(confirm).toHaveBeenCalledWith(UNSAVED_EDITS_QUESTION);
    });

    it("goes on when the answer is yes", () => {
      confirm.mockReturnValue(true);
      renderAt("/settings/llm-provider", { unsaved: true });
      expect(click(link("Passkeys"))).toBe(true);
      expect(confirm).toHaveBeenCalledTimes(1);
    });

    it("asks before the TopBar's Workspace tab leaves the page with unsaved edits (#52)", () => {
      renderAt("/settings/shared-ai", { unsaved: true });
      expect(click(link("Workspace"))).toBe(false);
      expect(confirm).toHaveBeenCalledWith(UNSAVED_EDITS_QUESTION);
    });

    it("never asks for the row already shown, /settings's first item included", () => {
      renderAt("/settings", { unsaved: true });
      click(link("LLM Provider"));
      expect(confirm).not.toHaveBeenCalled();
    });

    it("asks before Enter in the filter opens another row, and opens it on yes", () => {
      renderAt("/settings/llm-provider", { unsaved: true });
      const filter = screen.getByRole("searchbox", { name: "Filter settings" });
      fireEvent.change(filter, { target: { value: "passkeys" } });
      fireEvent.keyDown(filter, { key: "Enter" });
      expect(confirm).toHaveBeenCalledWith(UNSAVED_EDITS_QUESTION);
      expect(router.push).not.toHaveBeenCalled();
      confirm.mockReturnValue(true);
      fireEvent.keyDown(filter, { key: "Enter" });
      expect(router.push).toHaveBeenCalledWith("/settings/passkeys");
    });

    it("asks when the tab is closed or reloaded with unsaved edits, and not without", () => {
      const { unmount } = renderAt("/settings/llm-provider", { unsaved: true });
      const event = new Event("beforeunload", { cancelable: true });
      window.dispatchEvent(event);
      expect(event.defaultPrevented).toBe(true);
      unmount();
      renderAt("/settings/llm-provider");
      const after = new Event("beforeunload", { cancelable: true });
      window.dispatchEvent(after);
      expect(after.defaultPrevented).toBe(false);
    });
  });

  // #87: what the panel says it is doing shows on its row: the lamp dimmed while it saves, then the
  // value flipped and the lamp relit.
  it("shows the open row saving while its panel saves, and flips it when the save is done", async () => {
    const noop = () => {};
    const media = (query: string) => ({ matches: false, media: query, addEventListener: noop, removeEventListener: noop });
    vi.stubGlobal("matchMedia", media as unknown as typeof window.matchMedia);
    // The board's queries answer so it has settled: nothing flips while it loads. The Plugins
    // list, which this row shows, loads; the rest fail.
    vi.stubGlobal(
      "fetch",
      vi.fn((path: string) =>
        path === "/api/settings/plugins"
          ? Promise.resolve(json({ plugins: [plugin("tastytrade")] }))
          : Promise.reject(new Error("down"))
      )
    );
    renderAt("/settings/plugins/tastytrade", { saving: true, plugins: [plugin("tastytrade")] });
    await act(() => new Promise((resolve) => setTimeout(resolve, 50)));
    const row = link("tastytrade").closest("tr")!;
    const lamp = () => row.querySelector(".so-lamp")!;
    expect(lamp().getAttribute("data-lamp")).toBe("saving");
    fireEvent.click(screen.getByRole("button", { name: "Finish save" }));
    expect(lamp().getAttribute("data-lamp")).toBe("lit");
    expect(lamp().hasAttribute("data-relight")).toBe(true);
    const chars = [...row.querySelectorAll(".settings-col-value .so-flip-char")];
    expect(chars.map((c) => c.textContent).join("")).toBe("on");
    expect(chars.every((c) => c.hasAttribute("data-flip"))).toBe(true);
  });

  // #91: a row whose data failed to load claims nothing: "couldn't load" under the `unknown`
  // lamp, the error line above the board, and its real state once the data loads.
  it("shows rows whose data couldn't load as unknown, then their real state once it loads", async () => {
    const settings = [
      { name: "LLM_PROVIDER", tier: "setup", source: "stored", editable: true, secret: false, value: "anthropic" },
      { name: "ANTHROPIC_API_KEY", tier: "setup", source: "stored", editable: true, secret: true, set: true, last4: "WXYZ" },
    ];
    let up = false;
    vi.stubGlobal(
      "fetch",
      vi.fn((path: string) => {
        if (!up && (path === "/api/settings" || path === "/api/settings/plugins")) return Promise.reject(new Error("down"));
        // Whether Shared AI lends one never loads; with a key of the User's own it doesn't matter.
        if (path === "/api/settings/ai") return Promise.reject(new Error("down"));
        if (path === "/api/settings") return Promise.resolve(json({ settings }));
        if (path === "/api/settings/plugins") return Promise.resolve(json({ plugins: [plugin("news")] }));
        const ok = { state: "ok", message: "", checkedAt: "2026-12-15T00:00:00Z" };
        if (path === "/api/settings/llm-checks") return Promise.resolve(json({ provider: ok, fallback: { state: "none" } }));
        return new Promise<Response>(() => {});
      })
    );
    const { client } = renderAt("/settings/passkeys", { plugins: [plugin("news")] });
    await act(() => new Promise((resolve) => setTimeout(resolve, 20)));
    const rowOf = (name: string) => link(name).closest("tr")!;
    const lampOf = (name: string) => rowOf(name).querySelector(".so-lamp")!.getAttribute("data-lamp");
    const valueOf = (name: string) => rowOf(name).querySelector(".settings-col-value")!.getAttribute("title");
    for (const name of ["LLM Provider", "LLM Provider advanced", "news"]) {
      expect(lampOf(name)).toBe("unknown");
      expect(valueOf(name)).toBe("couldn't load");
      expect(within(rowOf(name)).getByText("Unknown")).toBeTruthy();
    }
    const alerts = screen.getAllByRole("alert").map((a) => a.textContent);
    expect(alerts).toEqual(expect.arrayContaining([expect.stringContaining("Couldn't load settings: down")]));
    expect(alerts).toEqual(expect.arrayContaining([expect.stringContaining("Couldn't load plugins: down")]));
    expect(alerts).toEqual(
      expect.arrayContaining([expect.stringContaining("Couldn't load whether Shared AI lends the server's LLM Provider: down")])
    );

    // The server comes back and the board asks again (a retry, or a reload's fresh answers).
    up = true;
    await act(async () => {
      await client.refetchQueries({ queryKey: SETTINGS_QUERY_KEY, exact: true });
      await client.refetchQueries({ queryKey: PLUGIN_SETTINGS_QUERY_KEY, exact: true });
    });
    await waitFor(() => expect(lampOf("LLM Provider")).toBe("lit"));
    expect(valueOf("LLM Provider")).toBe("Anthropic");
    expect(lampOf("news")).toBe("lit");
    expect(valueOf("news")).toBe("on");
    expect(screen.queryByText(/Couldn't load settings/)).toBeNull();
  });

  // #88: as the board loads, it checks the LLM Provider and each Broker due a check, each row
  // `checking` until its answer comes back, then red with its reason, without opening the row.
  it("checks the LLM Provider and a Broker on load, showing each red with its reason", async () => {
    let answerLlm!: () => void;
    let answerBroker!: () => void;
    const settings = [
      { name: "LLM_PROVIDER", tier: "setup", source: "stored", editable: true, secret: false, value: "anthropic" },
      { name: "ANTHROPIC_API_KEY", tier: "setup", source: "stored", editable: true, secret: true, set: true, last4: "WXYZ" },
    ];
    const token = { key: "token", label: "Token", description: "", source: "stored", editable: true, required: true, missing: false, perUser: true, type: "secret", set: true, last4: "1234" };
    const broker = { ...plugin("tasty"), settings: [token], connection: { state: "not-checked" } } as PluginView;
    const failedBroker = { ...broker, connection: { state: "failed", message: "Credentials refused.", checkedAt: new Date().toISOString() } };
    const fetchMock = vi.fn((path: string) => {
      if (path === "/api/settings/llm-checks") {
        return new Promise<Response>((resolve) => {
          answerLlm = () =>
            resolve(json({ provider: { state: "failed", reason: "bad-key", message: "x", checkedAt: "2026-12-15T00:00:00Z" }, fallback: { state: "none" } }));
        });
      }
      if (path === "/api/settings/plugins/tasty/check-on-load") {
        return new Promise<Response>((resolve) => (answerBroker = () => resolve(json({ plugins: [failedBroker] }))));
      }
      if (path === "/api/settings/plugins") return Promise.resolve(json({ plugins: [broker] }));
      if (path === "/api/settings") return Promise.resolve(json({ settings }));
      return new Promise<Response>(() => {});
    });
    vi.stubGlobal("fetch", fetchMock);
    renderAt("/settings/passkeys", { role: "user", plugins: [broker] });
    await act(() => new Promise((resolve) => setTimeout(resolve, 20)));
    const lampOf = (name: string) => link(name).closest("tr")!.querySelector(".so-lamp")!.getAttribute("data-lamp");
    const valueOf = (name: string) => link(name).closest("tr")!.querySelector(".settings-col-value")!.getAttribute("title");
    expect(lampOf("LLM Provider")).toBe("checking");
    expect(lampOf("tasty")).toBe("checking");
    await act(async () => {
      answerLlm();
      answerBroker();
      await new Promise((resolve) => setTimeout(resolve, 20));
    });
    expect(lampOf("LLM Provider")).toBe("failing");
    expect(valueOf("LLM Provider")).toBe("Anthropic · key refused");
    expect(lampOf("tasty")).toBe("failing");
    expect(valueOf("tasty")).toBe("Credentials refused.");
    expect(fetchMock.mock.calls.filter(([path]) => path === "/api/settings/plugins/tasty/check-on-load")).toHaveLength(1);
  });

  // #89: a lit lamp means set, and no check has failed. A Broker whose on-load check came back
  // without checking (the server didn't find it ready) is set and not checked yet: lit, and its
  // value cell says so.
  it("keeps a set Broker whose connection hasn't been checked lit, reading not checked yet", async () => {
    const token = { key: "token", label: "Token", description: "", source: "stored", editable: true, required: true, missing: false, perUser: true, type: "secret", set: true, last4: "1234" };
    const broker = { ...plugin("tasty"), settings: [token], connection: { state: "not-checked" } } as PluginView;
    const fetchMock = vi.fn((path: string) => {
      // The server answers with the list as it is: the connection still not checked.
      if (path === "/api/settings/plugins/tasty/check-on-load") return Promise.resolve(json({ plugins: [broker] }));
      if (path === "/api/settings/plugins") return Promise.resolve(json({ plugins: [broker] }));
      return new Promise<Response>(() => {});
    });
    vi.stubGlobal("fetch", fetchMock);
    renderAt("/settings/passkeys", { role: "user", plugins: [broker] });
    await act(() => new Promise((resolve) => setTimeout(resolve, 20)));
    const row = link("tasty").closest("tr")!;
    expect(fetchMock.mock.calls.filter(([path]) => path === "/api/settings/plugins/tasty/check-on-load")).toHaveLength(1);
    expect(row.querySelector(".so-lamp")!.getAttribute("data-lamp")).toBe("lit");
    expect(row.querySelector(".settings-col-value")!.getAttribute("title")).toBe("not checked yet");
  });
});
