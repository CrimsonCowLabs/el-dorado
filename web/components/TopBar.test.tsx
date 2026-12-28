// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { usePathname, useRouter } from "next/navigation";
import { useDisabledPlugins } from "../lib/pluginAvailability";
import { registerPluginPage } from "../lib/pluginPages";
import { LeaveGuardContext } from "./leaveGuard";
import { useWebPluginsLoaded } from "./useShownPluginPages";
import TopBar from "./TopBar";

// The TopBar (#52, ADR-0018): sticky, the same on every page, with the Workspace · Accounts ·
// Settings tabs (the current one marked) and the user menu under the signed-in username.

vi.mock("next/navigation", () => ({ usePathname: vi.fn(), useRouter: vi.fn() }));

function renderAt(pathname: string, guard = () => true) {
  vi.mocked(usePathname).mockReturnValue(pathname);
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return render(
    <QueryClientProvider client={client}>
      <LeaveGuardContext.Provider value={guard}>
        <TopBar />
      </LeaveGuardContext.Provider>
    </QueryClientProvider>
  );
}

const tabs = () => screen.getByRole("navigation", { name: "Pages" });
const tab = (name: string) => screen.getByRole("link", { name });

describe("TopBar", () => {
  beforeEach(() => {
    vi.mocked(useRouter).mockReturnValue({ push: vi.fn() } as unknown as ReturnType<typeof useRouter>);
    vi.stubGlobal(
      "fetch",
      vi.fn(async (url: string) =>
        url === "/auth/session"
          ? new Response(JSON.stringify({ signedIn: true, username: "aaron" }))
          : new Promise<Response>(() => {})
      )
    );
  });
  afterEach(() => {
    cleanup();
    vi.unstubAllGlobals();
    useDisabledPlugins.setState({ disabled: undefined });
  });

  it("stays at the top while the page scrolls", () => {
    renderAt("/");
    expect(screen.getByRole("banner").className).toContain("sticky");
    expect(screen.getByRole("banner").className).toContain("top-0");
  });

  it("has the Workspace, Accounts and Settings tabs, folded away below about 720px", () => {
    renderAt("/");
    expect(tab("Workspace").getAttribute("href")).toBe("/");
    expect(tab("Accounts").getAttribute("href")).toBe("/accounts");
    expect(tab("Settings").getAttribute("href")).toBe("/settings");
    expect(tabs().className).toContain("hidden");
    expect(tabs().className).toContain("min-[720px]:flex");
  });

  it("marks the current page's tab, on every page", () => {
    for (const [path, current] of [
      ["/", "Workspace"],
      ["/accounts", "Accounts"],
      ["/settings", "Settings"],
      ["/settings/plugins/tastytrade", "Settings"],
    ]) {
      renderAt(path);
      const marked = ["Workspace", "Accounts", "Settings"].filter((n) => tab(n).getAttribute("aria-current") === "page");
      expect(marked).toEqual([current]);
      cleanup();
    }
  });

  it("shows the user menu under the signed-in username, and no ⚙ or ⏻", async () => {
    renderAt("/accounts");
    expect(await screen.findByRole("button", { name: /aaron/ })).toBeTruthy();
    expect(screen.queryByText("⚙")).toBeNull();
    expect(screen.queryByText("⏻")).toBeNull();
  });

  it("never wraps, and keeps the symbol search wide enough to read", () => {
    renderAt("/");
    expect(screen.getByRole("banner").className).toContain("whitespace-nowrap");
    const search = screen.getByRole("button", { name: /search symbol/ });
    expect(search.className).toContain("xl:min-w-[220px]");
    expect(search.className).not.toContain("min-w-0");
  });

  it("shows the Market Session abbreviated from 1280px, in full from 1920px and in its tooltip", () => {
    renderAt("/");
    const full = screen.getByTitle(/^NYSE ARCA /);
    expect(full.className).toContain("hidden xl:inline");
    expect(full.textContent).toMatch(/● (CORE|OVERNIGHT|EARLY|LATE|CLOSED) · OPT (OPEN|CLOSED)/);
  });

  it("has the feeds lamp in place of the inline feed list", () => {
    renderAt("/");
    expect(screen.getByRole("button", { name: "Feeds: connecting…" })).toBeTruthy();
    expect(screen.queryByText(/^feeds:/)).toBeNull();
  });

  it("asks before a tab leaves a page with unsaved edits, and stays when the answer is no", () => {
    const guard = vi.fn(() => false);
    renderAt("/settings/ai", guard);
    expect(fireEvent.click(tab("Workspace"), { button: 0 })).toBe(false);
    expect(guard).toHaveBeenCalledTimes(1);
  });

  // A Plugin page's tab (Plugin API 2.12.0, ADR-0027, #146).
  describe("with a Plugin page", () => {
    registerPluginPage({ pluginId: "example", label: "Proverbs", component: () => null });
    useWebPluginsLoaded.setState({ loaded: true });

    it("has its tab after the built-ins, marked on every path below it", () => {
      useDisabledPlugins.setState({ disabled: new Set() });
      renderAt("/p/example/topic/risk");
      const names = Array.from(tabs().querySelectorAll("a")).map((a) => a.textContent);
      expect(names).toEqual(["Workspace", "Accounts", "Settings", "Proverbs"]);
      expect(tab("Proverbs").getAttribute("href")).toBe("/p/example");
      expect(tab("Proverbs").getAttribute("aria-current")).toBe("page");
      expect(tab("Workspace").getAttribute("aria-current")).toBeNull();
    });

    it("has no tab while its Plugin is switched off, or before the page knows", () => {
      useDisabledPlugins.setState({ disabled: new Set(["example"]) });
      renderAt("/");
      expect(screen.queryByRole("link", { name: "Proverbs" })).toBeNull();
      cleanup();
      useDisabledPlugins.setState({ disabled: undefined });
      renderAt("/");
      expect(screen.queryByRole("link", { name: "Proverbs" })).toBeNull();
    });
  });
});
