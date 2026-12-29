// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { usePathname } from "next/navigation";
import SettingsShell from "./SettingsShell";
import { apiGet, apiPost, apiPut } from "../../lib/api";
import { UNSAVED_EDITS_QUESTION } from "../../lib/pluginsPage";
import { PLUGIN_SETTINGS_QUERY_KEY, type PluginView } from "../../lib/pluginSettings";
import type { SettingView } from "../../lib/settingsForm";
import { webSessionQuery } from "../../lib/useWebSession";
import type { BrokerSummary } from "../../lib/linkedPortfolio";
import type { AiAvailability } from "../../lib/aiAvailability";

// Each Settings item's panel saves on its own, with one amber Save (#85), in the page's frame
// against a stubbed API: Save sends only that item's changes, its status line says what happened,
// and leaving a row or the page with unsaved edits asks first. Replaces the Settings page's
// shared draft and footer (#51).

const router = vi.hoisted(() => ({ push: vi.fn(), replace: vi.fn() }));
vi.mock("next/navigation", () => ({ usePathname: vi.fn(), useRouter: () => router }));
vi.mock("../../lib/api", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../../lib/api")>()),
  apiGet: vi.fn(),
  apiPut: vi.fn(),
  apiPost: vi.fn(),
}));

const plain = (name: string, value: string | null, tier: SettingView["tier"] = "advanced"): SettingView => ({
  name,
  tier,
  source: "default",
  editable: true,
  secret: false,
  value,
});

const settings: SettingView[] = [
  plain("LLM_PROVIDER", "groq", "setup"),
  { name: "GROQ_API_KEY", tier: "setup", source: "stored", editable: true, secret: true, set: true, last4: "WXYZ" },
  plain("LLM_MODEL", null, "setup"),
  plain("OLLAMA_MODEL", null),
  plain("TRADING_ENABLED", "true"),
];

let client: QueryClient;
function renderAt(
  pathname: string,
  { role = "admin" as "admin" | "user", plugins, brokers = [] }: { role?: "admin" | "user"; plugins?: PluginView[]; brokers?: BrokerSummary[] } = {}
) {
  vi.mocked(usePathname).mockReturnValue(pathname);
  client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  client.setQueryData(webSessionQuery.queryKey, { signedIn: true, username: "ann", role });
  if (plugins) client.setQueryData(PLUGIN_SETTINGS_QUERY_KEY, { plugins });
  client.setQueryData(["brokers"], brokers);
  return render(
    <QueryClientProvider client={client}>
      <SettingsShell />
    </QueryClientProvider>
  );
}

const field = (label: string) => screen.findByLabelText(label, { exact: false }) as Promise<HTMLInputElement>;
const link = (name: string) => screen.getByRole("link", { name });
const button = (name: string) => screen.getByRole("button", { name }) as HTMLButtonElement;
const click = (el: HTMLElement) => fireEvent.click(el, { button: 0 });

describe("an item's panel", () => {
  let confirm: ReturnType<typeof vi.fn>;
  beforeEach(() => {
    confirm = vi.fn(() => false);
    vi.stubGlobal("confirm", confirm);
    // /auth/session is never fetched: the tests put the signed-in User in the cache.
    vi.stubGlobal("fetch", vi.fn(() => new Promise<Response>(() => {})));
    // Only the Settings answer; the TopBar's status and version (#52) never do.
    vi.mocked(apiGet).mockImplementation((path: string) =>
      path === "/api/settings" ? Promise.resolve({ settings }) : new Promise(() => {})
    );
  });
  afterEach(() => {
    cleanup();
    vi.unstubAllGlobals();
    vi.clearAllMocks();
  });

  describe("saving", () => {
    it("saves only that item's changes, confirms it, and stops asking", async () => {
      const saved = settings.map((s) => (s.name === "OLLAMA_MODEL" ? { ...s, source: "stored" as const, value: "llama3" } : s));
      vi.mocked(apiPut).mockResolvedValue({ settings: saved });
      renderAt("/settings/llm-advanced");
      const model = await field("Ollama model");
      expect(button("Save").disabled).toBe(true);
      fireEvent.change(model, { target: { value: "llama3" } });
      click(button("Save"));
      await screen.findByText("✓ Saved");
      expect(apiPut).toHaveBeenCalledTimes(1);
      expect(apiPut).toHaveBeenCalledWith("/api/settings", { OLLAMA_MODEL: "llama3" });
      expect(model.value).toBe("llama3");
      expect(click(link("Passkeys"))).toBe(true);
      expect(confirm).not.toHaveBeenCalled();
    });

    it("keeps an edit made while it saves, unsaved, and never saves twice at once", async () => {
      let answer: (value: { settings: SettingView[] }) => void = () => {};
      vi.mocked(apiPut).mockReturnValue(new Promise((resolve) => (answer = resolve)));
      renderAt("/settings/llm-provider");
      const model = await field("Model");
      fireEvent.change(model, { target: { value: "llama-3.3" } });
      click(button("Save"));
      await screen.findByRole("button", { name: "Saving…" });
      fireEvent.change(model, { target: { value: "llama-4" } });
      expect(button("Saving…").disabled).toBe(true);
      answer({ settings: settings.map((s) => (s.name === "LLM_MODEL" ? { ...s, source: "stored" as const, value: "llama-3.3" } : s)) });
      await screen.findByRole("button", { name: "Save" });
      expect(apiPut).toHaveBeenCalledTimes(1);
      expect(model.value).toBe("llama-4");
      expect(button("Save").disabled).toBe(false);
      expect(screen.queryByText("✓ Saved")).toBeNull();
    });

    it("never sends another item's unsaved edits", async () => {
      vi.mocked(apiPut).mockResolvedValue({ settings });
      // An edit left in the LLM Provider's panel, dropped on the way to the Trading Switch's.
      const { unmount } = renderAt("/settings/llm-provider");
      fireEvent.change(await field("Model"), { target: { value: "llama-3.3" } });
      unmount();
      confirm.mockReturnValue(true);
      renderAt("/settings/trading-switch");
      fireEvent.change(await field("Trading Switch"), { target: { value: "false" } });
      click(button("Save"));
      await waitFor(() => expect(apiPut).toHaveBeenCalledTimes(1));
      expect(apiPut).toHaveBeenCalledWith("/api/settings", { TRADING_ENABLED: "false" });
    });

    it("saves a Broker's own Settings with its Plugin's per-user endpoint, and nothing else", async () => {
      const broker: PluginView = {
        id: "tasty",
        name: "Tasty",
        description: "",
        enabled: true,
        source: "default",
        editable: true,
        needsSetup: false,
        settings: [
          {
            key: "token",
            label: "Your token",
            description: "",
            type: "secret",
            set: false,
            last4: null,
            perUser: true,
            source: "default",
            editable: true,
            required: false,
            missing: false,
          },
        ],
      };
      vi.mocked(apiPut).mockResolvedValue({ plugins: [broker] });
      renderAt("/settings/brokers/tasty", { plugins: [broker] });
      fireEvent.change(await field("Your token"), { target: { value: "t-123" } });
      click(button("Save"));
      await screen.findByText("✓ Saved");
      expect(apiPut).toHaveBeenCalledTimes(1);
      expect(apiPut).toHaveBeenCalledWith("/api/settings/plugins", { tasty: { token: "t-123" } });
    });
  });

  describe("a Broker's panel (#93)", () => {
    // The paper broker has no per-user Settings and no Trade Grant, so it has no row on the
    // board, but its panel still opens at /settings/brokers/paper-broker.
    const paper = (enabled: boolean): PluginView => ({
      id: "paper-broker",
      name: "@crimsoncowlabs/el-dorado-plugin-paper-broker",
      description: "",
      enabled,
      source: "stored",
      editable: true,
      settings: [],
      needsSetup: false,
      connection: { state: "ok", message: "The paper broker is simulated.", checkedAt: "2026-12-01T15:00:00.000Z" },
    });
    const brokers = (enabled: boolean): BrokerSummary[] => [{ id: "paper-broker", name: "Paper broker", enabled }];
    const OFF_NOTE = /isn.t switched on/;

    it("doesn't say its Broker is off while its Plugin is on", async () => {
      renderAt("/settings/brokers/paper-broker", { plugins: [paper(true)], brokers: brokers(true) });
      await screen.findByText("The paper broker is simulated.");
      expect(screen.queryByText(OFF_NOTE)).toBeNull();
    });

    it("says its Broker isn't switched on while its Plugin is off", async () => {
      renderAt("/settings/brokers/paper-broker", { plugins: [paper(false)], brokers: brokers(false) });
      expect((await screen.findByText(OFF_NOTE)).textContent).toContain("An Admin switches Brokers on in Plugins.");
    });

    it("says a Plugin that is no Broker, and has nothing per-user, has no panel here", async () => {
      const example = { ...paper(true), id: "example", connection: undefined };
      renderAt("/settings/brokers/example", { plugins: [paper(true), example], brokers: brokers(true) });
      await screen.findByText(/Nothing called .example. has a panel here/);
      expect(screen.queryByText(OFF_NOTE)).toBeNull();
    });

    it("opens a trading Plugin's panel, with its Trade Grant, though it registered no Broker", async () => {
      const bot = { ...paper(true), id: "bot", connection: undefined, tradeGrant: false };
      renderAt("/settings/brokers/bot", { plugins: [bot], brokers: [] });
      await screen.findByLabelText("Trade Grant");
      expect(screen.queryByText(OFF_NOTE)).toBeNull();
    });
  });

  describe("Alert delivery (#165)", () => {
    const withChannels: SettingView[] = [
      ...settings,
      plain("NTFY_TOPIC_URL", null),
      { name: "NTFY_ACCESS_TOKEN", tier: "advanced", source: "default", editable: true, secret: true, set: false, last4: null },
      { name: "TELEGRAM_BOT_TOKEN", tier: "advanced", source: "stored", editable: true, secret: true, set: true, last4: "9xYz" },
      plain("TELEGRAM_CHAT_ID", "42"),
    ];
    beforeEach(() => {
      vi.mocked(apiGet).mockImplementation((path: string) =>
        path === "/api/settings" ? Promise.resolve({ settings: withChannels }) : new Promise(() => {})
      );
    });

    it("tests ntfy with the topic typed, unsaved, and says it was sent", async () => {
      vi.mocked(apiPost).mockResolvedValue({ ok: true, message: "Sent a test message to your ntfy topic." });
      renderAt("/settings/alert-delivery");
      fireEvent.change(await field("ntfy topic URL"), { target: { value: "https://ntfy.sh/ann-alerts" } });
      click(button("Test ntfy"));
      await screen.findByText("✓ Sent a test message to your ntfy topic.");
      expect(apiPost).toHaveBeenCalledWith("/api/alerts/channels/ntfy/test", { NTFY_TOPIC_URL: "https://ntfy.sh/ann-alerts" });
    });

    it("tests Telegram with the saved token, which the browser never holds, and shows why it failed", async () => {
      vi.mocked(apiPost).mockResolvedValue({ ok: false, message: "Couldn't send it: Telegram answered: Unauthorized." });
      renderAt("/settings/alert-delivery");
      await field("Telegram chat ID");
      click(button("Test Telegram"));
      await screen.findByText("Couldn't send it: Telegram answered: Unauthorized.");
      expect(apiPost).toHaveBeenCalledWith("/api/alerts/channels/telegram/test", {});
    });

    it("saves the channels as the User's own Settings", async () => {
      vi.mocked(apiPut).mockResolvedValue({ settings: withChannels });
      renderAt("/settings/alert-delivery");
      fireEvent.change(await field("Telegram chat ID"), { target: { value: "@ann_alerts" } });
      click(button("Save"));
      await waitFor(() => expect(apiPut).toHaveBeenCalledWith("/api/settings", { TELEGRAM_CHAT_ID: "@ann_alerts" }));
    });
  });

  describe("the status line", () => {
    it("shows a failed save's error in place, and keeps the edit", async () => {
      vi.mocked(apiPut).mockRejectedValue(new Error("TRADING_ENABLED must be true or false"));
      renderAt("/settings/trading-switch");
      fireEvent.change(await field("Trading Switch"), { target: { value: "false" } });
      click(button("Save"));
      expect((await screen.findByRole("alert")).textContent).toBe("TRADING_ENABLED must be true or false");
      expect(button("Save").disabled).toBe(false);
    });

    it("says Saved until the next edit", async () => {
      vi.mocked(apiPut).mockResolvedValue({ settings: settings.map((s) => (s.name === "TRADING_ENABLED" ? { ...s, value: "false" } : s)) });
      renderAt("/settings/trading-switch");
      const select = await field("Trading Switch");
      fireEvent.change(select, { target: { value: "false" } });
      click(button("Save"));
      await screen.findByText("✓ Saved");
      fireEvent.change(select, { target: { value: "true" } });
      expect(screen.queryByText("✓ Saved")).toBeNull();
      expect(screen.getByText(/Changes apply to the next request/)).toBeTruthy();
    });

    it("warns about a failed Test connection without disabling Save", async () => {
      vi.mocked(apiPost).mockResolvedValue({ ok: false, reason: "bad-key", message: "Groq rejected the API key." });
      renderAt("/settings/llm-provider");
      fireEvent.change(await field("Model"), { target: { value: "llama-3.3" } });
      click(button("Test connection"));
      const warning = await screen.findByText(/Groq rejected the API key/);
      expect(warning.textContent).toContain("You can still save");
      expect(button("Save").disabled).toBe(false);
    });
  });

  describe("unsaved edits", () => {
    it("marks the row, asks before another row, and not after Discard", async () => {
      renderAt("/settings/llm-advanced");
      const model = await field("Ollama model");
      expect(click(link("Passkeys"))).toBe(true);
      expect(confirm).not.toHaveBeenCalled();

      fireEvent.change(model, { target: { value: "llama3" } });
      expect(link("LLM Provider advanced").closest("tr")?.hasAttribute("data-unsaved")).toBe(true);
      expect(link("Trading Switch").closest("tr")?.hasAttribute("data-unsaved")).toBe(false);
      expect(click(link("Passkeys"))).toBe(false);
      expect(confirm).toHaveBeenCalledWith(UNSAVED_EDITS_QUESTION);

      confirm.mockClear();
      click(button("Discard"));
      expect(model.value).toBe("");
      expect(link("LLM Provider advanced").closest("tr")?.hasAttribute("data-unsaved")).toBe(false);
      expect(click(link("Passkeys"))).toBe(true);
      expect(confirm).not.toHaveBeenCalled();
    });

    it("asks before the page is left or closed with unsaved edits", async () => {
      renderAt("/settings/trading-switch");
      fireEvent.change(await field("Trading Switch"), { target: { value: "false" } });
      expect(click(link("Workspace"))).toBe(false);
      expect(confirm).toHaveBeenCalledWith(UNSAVED_EDITS_QUESTION);
      const event = new Event("beforeunload", { cancelable: true });
      window.dispatchEvent(event);
      expect(event.defaultPrevented).toBe(true);
    });
  });
});

describe("the Personal panels of a User who isn't an Admin (#64)", () => {
  const tradingSwitch = plain("TRADING_ENABLED", "true");

  beforeEach(() => {
    vi.stubGlobal("fetch", vi.fn(() => new Promise<Response>(() => {})));
  });
  afterEach(() => {
    cleanup();
    vi.unstubAllGlobals();
    vi.clearAllMocks();
  });

  it("lets them set up their own LLM Provider, and says they have none yet (#69)", async () => {
    const none: AiAvailability = { available: false, source: null, sharedAi: false, ownIsServers: false };
    vi.mocked(apiGet).mockImplementation((path: string) => {
      if (path === "/api/settings") return Promise.resolve({ settings: [plain("LLM_PROVIDER", "anthropic", "setup"), tradingSwitch] });
      if (path === "/api/settings/ai") return Promise.resolve(none);
      return new Promise(() => {});
    });
    renderAt("/settings/llm-provider", { role: "user" });
    expect(await field("LLM Provider")).toBeTruthy();
    expect(await screen.findByText(/Set up your own LLM Provider/)).toBeTruthy();
  });

  it("tells them when they use the server's LLM Provider through Shared AI (#69)", async () => {
    const shared: AiAvailability = { available: true, source: "shared", sharedAi: true, ownIsServers: false };
    vi.mocked(apiGet).mockImplementation((path: string) => {
      if (path === "/api/settings") return Promise.resolve({ settings: [tradingSwitch] });
      if (path === "/api/settings/ai") return Promise.resolve(shared);
      return new Promise(() => {});
    });
    renderAt("/settings/llm-provider", { role: "user" });
    expect(await screen.findByText(/uses the server's LLM Provider, which an Admin shares/)).toBeTruthy();
  });
});

// The Server items with panels of their own (#86): each Plugin, the License Key and the Market
// data order, moved from the Plugins page (eodgooch/OpenTerminal#252) into the board's panels,
// against a stubbed API. Enabling, the setup steps, Check and the status refresh behave as they
// did there.
describe("the Server items' panels (#86)", () => {
  const AT = "2026-12-05T18:30:00.000Z";
  const topic: PluginView["settings"][number] = {
    key: "topic",
    label: "Proverb topic",
    description: "What the proverbs are about.",
    type: "text",
    value: "any",
    source: "default",
    editable: true,
    required: false,
    missing: false,
  };
  const news = (over: Partial<PluginView> = {}): PluginView => ({
    id: "news",
    name: "Newsfeed",
    description: "Headlines in a widget.",
    enabled: false,
    source: "default",
    editable: true,
    settings: [],
    needsSetup: false,
    ...over,
  });
  const licenseKey: SettingView = {
    name: "ELDORADO_LICENSE_KEY",
    tier: "plugins",
    source: "stored",
    editable: true,
    secret: true,
    set: true,
    last4: "K9pQ",
  };
  const quotes = {
    kind: "quotes" as const,
    order: "default" as const,
    sources: [
      { id: "a", name: "Alpha", enabled: true },
      { id: "b", name: "Beta", enabled: true },
    ],
  };

  let plugins: PluginView[];
  beforeEach(() => {
    plugins = [news()];
    vi.stubGlobal("confirm", vi.fn(() => false));
    vi.stubGlobal("fetch", vi.fn(() => new Promise<Response>(() => {})));
    vi.mocked(apiGet).mockImplementation((path: string) => {
      if (path === "/api/settings") return Promise.resolve({ settings: [...settings, licenseKey] });
      if (path === "/api/settings/plugins") return Promise.resolve({ plugins });
      if (path === "/api/settings/plugins/market-data-sources") return Promise.resolve({ kinds: [quotes] });
      return new Promise(() => {});
    });
  });
  afterEach(() => {
    cleanup();
    vi.useRealTimers();
    vi.unstubAllGlobals();
    vi.clearAllMocks();
  });

  const rowOf = (name: string) => link(name).closest("tr")!;
  const title = () => screen.getByRole("heading", { level: 2 });

  describe("a Plugin", () => {
    it("opens at /settings/plugins/<id> under its name, with its description, Docs link and setup steps", async () => {
      plugins = [
        news({
          homepage: "https://example.com/docs",
          setupSteps: [{ text: "Make an account.", url: "https://example.com/sign-up", kind: "info", done: false }],
        }),
      ];
      renderAt("/settings/plugins/news");
      expect(await screen.findByText("Headlines in a widget.")).toBeTruthy();
      expect(title().textContent).toBe("Newsfeed");
      expect(rowOf("Newsfeed").hasAttribute("data-current")).toBe(true);
      expect(screen.getByRole("link", { name: "Docs ↗" }).getAttribute("href")).toBe("https://example.com/docs");
      expect(screen.getByText(/1\. Make an account\./)).toBeTruthy();
    });

    // #90: the switch is drafted like the Plugin's server Settings, and saved with them by the one Save.
    const valueOf = (name: string) => rowOf(name).querySelector(".settings-col-value")!.getAttribute("title");

    it("drafts its switch, saving nothing until Save, then flips its row's value and relights its lamp", async () => {
      vi.mocked(apiPut).mockImplementation(async () => {
        plugins = [news({ enabled: true })];
        return { plugins };
      });
      renderAt("/settings/plugins/news");
      const on = (await screen.findByLabelText("On")) as HTMLInputElement;
      expect(on.checked).toBe(false);
      expect(rowOf("Newsfeed").getAttribute("data-lamp")).toBe("unlit");
      fireEvent.click(on);
      expect(on.checked).toBe(true);
      expect(apiPut).not.toHaveBeenCalled();
      expect(rowOf("Newsfeed").hasAttribute("data-unsaved")).toBe(true);
      expect(rowOf("Newsfeed").getAttribute("data-lamp")).toBe("unlit");
      expect(document.querySelectorAll(".so-btn-primary")).toHaveLength(1);

      click(button("Save"));
      await screen.findByText("✓ Saved");
      expect(apiPut).toHaveBeenCalledTimes(1);
      expect(apiPut).toHaveBeenCalledWith("/api/settings/plugins", { news: { enabled: true } });
      await waitFor(() => expect(rowOf("Newsfeed").getAttribute("data-lamp")).toBe("lit"));
      expect(valueOf("Newsfeed")).toBe("on");
      expect(rowOf("Newsfeed").hasAttribute("data-unsaved")).toBe(false);
      expect((screen.getByLabelText("On") as HTMLInputElement).checked).toBe(true);
    });

    it("saves its switch and its server Settings together, with one Save", async () => {
      plugins = [news({ settings: [topic] })];
      vi.mocked(apiPut).mockImplementation(async () => {
        plugins = [news({ enabled: true, settings: [{ ...topic, value: "risk", source: "stored" }] })];
        return { plugins };
      });
      renderAt("/settings/plugins/news");
      fireEvent.click(await screen.findByLabelText("On"));
      fireEvent.change(screen.getByLabelText("Proverb topic"), { target: { value: "risk" } });
      expect(document.querySelectorAll(".so-btn-primary")).toHaveLength(1);
      click(button("Save"));
      await screen.findByText("✓ Saved");
      expect(apiPut).toHaveBeenCalledTimes(1);
      expect(apiPut).toHaveBeenCalledWith("/api/settings/plugins", { news: { enabled: true, topic: "risk" } });
      await waitFor(() => expect(valueOf("Newsfeed")).toBe("on"));
    });

    it("keeps the draft and shows the error in place when the Save is refused, changing nothing", async () => {
      plugins = [news({ settings: [topic] })];
      vi.mocked(apiPut).mockRejectedValue(new Error("news.topic is set by environment, so it can't be changed here."));
      renderAt("/settings/plugins/news");
      const on = (await screen.findByLabelText("On")) as HTMLInputElement;
      fireEvent.click(on);
      fireEvent.change(screen.getByLabelText("Proverb topic"), { target: { value: "risk" } });
      click(button("Save"));
      const error = await screen.findByRole("alert");
      expect(error.className).toBe("so-error");
      expect(error.textContent).toContain("set by environment");
      expect(on.checked).toBe(true);
      expect((screen.getByLabelText("Proverb topic") as HTMLInputElement).value).toBe("risk");
      expect(rowOf("Newsfeed").hasAttribute("data-unsaved")).toBe(true);
      expect(rowOf("Newsfeed").getAttribute("data-lamp")).toBe("unlit");
      expect(valueOf("Newsfeed")).not.toBe("on");
      expect(button("Save").disabled).toBe(false);
    });

    it("asks before its row or the page is left with only the switch changed, and not after Discard", async () => {
      const confirm = vi.fn(() => false);
      vi.stubGlobal("confirm", confirm);
      renderAt("/settings/plugins/news");
      const on = (await screen.findByLabelText("On")) as HTMLInputElement;
      fireEvent.click(on);
      expect(click(link("Passkeys"))).toBe(false);
      expect(confirm).toHaveBeenCalledWith(UNSAVED_EDITS_QUESTION);
      const event = new Event("beforeunload", { cancelable: true });
      window.dispatchEvent(event);
      expect(event.defaultPrevented).toBe(true);

      confirm.mockClear();
      click(button("Discard"));
      expect(on.checked).toBe(false);
      expect(rowOf("Newsfeed").hasAttribute("data-unsaved")).toBe(false);
      expect(click(link("Passkeys"))).toBe(true);
      expect(confirm).not.toHaveBeenCalled();
      expect(apiPut).not.toHaveBeenCalled();
    });

    it("checks its connection again with Check, a steel button, and shows the answer and the lamp", async () => {
      plugins = [news({ enabled: true, connection: { state: "failed", message: "Refused.", checkedAt: AT } })];
      vi.mocked(apiPost).mockImplementation(async () => ({
        plugins: [news({ enabled: true, connection: { state: "ok", message: "Connected, 2 feeds.", checkedAt: AT } })],
      }));
      renderAt("/settings/plugins/news");
      const check = await screen.findByRole("button", { name: "Check" });
      expect(check.className).toBe("so-btn");
      expect(rowOf("Newsfeed").getAttribute("data-lamp")).toBe("failing");
      fireEvent.click(check);
      expect(await screen.findByText("Connected, 2 feeds.")).toBeTruthy();
      expect(apiPost).toHaveBeenCalledWith("/api/settings/plugins/news/check", {});
      expect(rowOf("Newsfeed").getAttribute("data-lamp")).toBe("lit");
    });

    it("refreshes its status every few seconds while it is settling", async () => {
      vi.useFakeTimers({ shouldAdvanceTime: true });
      plugins = [news({ enabled: true, status: "not-checked" })];
      renderAt("/settings/plugins/news");
      expect(await screen.findByText("not checked yet")).toBeTruthy();
      plugins = [news({ enabled: true, status: "active" })];
      await vi.advanceTimersByTimeAsync(5000);
      expect(await screen.findByText("active")).toBeTruthy();
      expect(rowOf("Newsfeed").getAttribute("data-lamp")).toBe("lit");
    });

    it("saves its server Settings, and only this Plugin's, with the panel's one Save", async () => {
      plugins = [news({ enabled: true, settings: [topic] }), news({ id: "other", name: "Other", settings: [{ ...topic }] })];
      vi.mocked(apiPut).mockImplementation(async () => {
        plugins = [news({ enabled: true, settings: [{ ...topic, value: "risk", source: "stored" }] }), plugins[1]];
        return { plugins };
      });
      renderAt("/settings/plugins/news");
      const field = (await screen.findByLabelText("Proverb topic")) as HTMLInputElement;
      fireEvent.change(field, { target: { value: "risk" } });
      expect(rowOf("Newsfeed").hasAttribute("data-unsaved")).toBe(true);
      click(button("Save"));
      await screen.findByText("✓ Saved");
      expect(apiPut).toHaveBeenCalledTimes(1);
      expect(apiPut).toHaveBeenCalledWith("/api/settings/plugins", { news: { topic: "risk" } });
      expect(field.value).toBe("risk");
      expect(rowOf("Newsfeed").hasAttribute("data-unsaved")).toBe(false);
    });

    it("says so for a Plugin that isn't installed", async () => {
      renderAt("/settings/plugins/nope");
      expect((await screen.findByRole("alert")).textContent).toMatch(/Nothing called .nope. is installed/);
    });
  });

  it("lists 12 Plugins as rows, and the filter finds one by name", async () => {
    const names = ["Alpaca", "Benzinga", "Coinbase", "Databento", "Finviz", "Intrinio", "Polygon", "Quiver", "Tiingo", "Unusual Whales", "Zacks", "Nasdaq"];
    plugins = names.map((name, i) => news({ id: `p${i}`, name }));
    renderAt("/settings/license-key");
    await screen.findByRole("link", { name: "Tiingo" });
    for (const name of names) expect(link(name).getAttribute("href")).toMatch(/^\/settings\/plugins\/p\d+$/);
    fireEvent.change(screen.getByRole("searchbox", { name: "Filter settings" }), { target: { value: "tiin" } });
    const server = screen.getByRole("rowgroup", { name: "Server" });
    expect(within(server).getAllByRole("link").map((a) => a.textContent)).toEqual(["Tiingo"]);
  });

  describe("the License Key", () => {
    it("clears the key with its one Save, then asks the Plugins for their status again", async () => {
      vi.mocked(apiPut).mockResolvedValue({ settings: [...settings, { ...licenseKey, source: "default", set: false, last4: null }] });
      renderAt("/settings/license-key");
      await screen.findByText("saved · ••••K9pQ");
      const pluginLoads = () => vi.mocked(apiGet).mock.calls.filter(([path]) => path === "/api/settings/plugins").length;
      const before = pluginLoads();
      click(button("Clear"));
      expect(screen.getByText("will be cleared when you save")).toBeTruthy();
      click(button("Save"));
      await screen.findByText("✓ Saved");
      expect(apiPut).toHaveBeenCalledWith("/api/settings", { ELDORADO_LICENSE_KEY: null });
      await waitFor(() => expect(pluginLoads()).toBeGreaterThan(before));
    });
  });

  describe("the Market data order", () => {
    it("moves a source with steel buttons and saves the order with its one Save", async () => {
      vi.mocked(apiPut).mockResolvedValue({ kinds: [{ ...quotes, order: "stored", sources: [...quotes.sources].reverse() }] });
      renderAt("/settings/market-data-order");
      click(await screen.findByRole("button", { name: "Move Alpha down for Quotes" }));
      expect(link("Market data order").closest("tr")?.hasAttribute("data-unsaved")).toBe(true);
      click(button("Save"));
      await screen.findByText("✓ Saved");
      expect(apiPut).toHaveBeenCalledWith("/api/settings/plugins/market-data-sources", { quotes: ["b", "a"] });
      expect(document.querySelectorAll(".so-btn-primary")).toHaveLength(1);
    });

    it("says so when no Plugin serves market data", async () => {
      vi.mocked(apiGet).mockImplementation((path: string) =>
        path === "/api/settings/plugins/market-data-sources" ? Promise.resolve({ kinds: [] }) : new Promise(() => {})
      );
      renderAt("/settings/market-data-order");
      expect(await screen.findByText(/No plugin serves market data/)).toBeTruthy();
      expect(screen.queryByRole("button", { name: "Save" })).toBeNull();
    });
  });
});
