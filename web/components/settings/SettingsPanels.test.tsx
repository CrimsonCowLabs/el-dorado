// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { usePathname } from "next/navigation";
import SettingsShell from "./SettingsShell";
import { apiGet, apiPost, apiPut } from "../../lib/api";
import { UNSAVED_EDITS_QUESTION } from "../../lib/pluginsPage";
import { PLUGIN_SETTINGS_QUERY_KEY, type PluginView } from "../../lib/pluginSettings";
import type { SettingView } from "../../lib/settingsForm";
import { webSessionQuery } from "../../lib/useWebSession";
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
function renderAt(pathname: string, { role = "admin" as "admin" | "user", plugins }: { role?: "admin" | "user"; plugins?: PluginView[] } = {}) {
  vi.mocked(usePathname).mockReturnValue(pathname);
  client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  client.setQueryData(webSessionQuery.queryKey, { signedIn: true, username: "ann", role });
  if (plugins) client.setQueryData(PLUGIN_SETTINGS_QUERY_KEY, { plugins });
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
