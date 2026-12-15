// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { usePathname } from "next/navigation";
import SettingsShell, { useUnsavedEdits } from "./SettingsShell";
import { UNSAVED_EDITS_QUESTION } from "../../lib/pluginsPage";

// The Settings page's frame (#51, ADR-0018): the TopBar (#52), a left nav with a link per
// section, the current one marked, and leaving a section or the page with unsaved edits asks first.

vi.mock("next/navigation", () => ({ usePathname: vi.fn(), useRouter: () => ({ push: vi.fn() }) }));

function Section({ unsaved }: { unsaved: boolean }) {
  useUnsavedEdits(unsaved);
  return <p>section body</p>;
}

function renderAt(pathname: string, unsaved = false) {
  vi.mocked(usePathname).mockReturnValue(pathname);
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return render(
    <QueryClientProvider client={client}>
      <SettingsShell>
        <Section unsaved={unsaved} />
      </SettingsShell>
    </QueryClientProvider>
  );
}

const navLink = (name: string) => screen.getByRole("link", { name });
/** Clicks a link; true when the navigation goes ahead (nothing prevented it). */
const click = (link: HTMLElement) => fireEvent.click(link, { button: 0 });

describe("SettingsShell", () => {
  let confirm: ReturnType<typeof vi.fn>;
  beforeEach(() => {
    confirm = vi.fn(() => false);
    vi.stubGlobal("confirm", confirm);
    // The TopBar's queries (status, version, the signed-in username) never answer here.
    vi.stubGlobal("fetch", vi.fn(() => new Promise<Response>(() => {})));
  });
  afterEach(() => {
    cleanup();
    vi.unstubAllGlobals();
  });

  it("links every section at its own URL, under the TopBar (#52) and its Workspace tab", () => {
    renderAt("/settings/ai");
    expect(navLink("AI").getAttribute("href")).toBe("/settings/ai");
    expect(navLink("Market data").getAttribute("href")).toBe("/settings/market-data");
    expect(navLink("Advanced").getAttribute("href")).toBe("/settings/advanced");
    expect(navLink("Profile").getAttribute("href")).toBe("/settings/profile");
    expect(navLink("Plugins").getAttribute("href")).toBe("/settings/plugins");
    expect(navLink("Workspace").getAttribute("href")).toBe("/");
    expect(screen.getByText("section body")).toBeTruthy();
  });

  it("marks the section the URL shows, the first one at /settings and Plugins at a Plugin's URL", () => {
    renderAt("/settings");
    expect(navLink("AI").getAttribute("aria-current")).toBe("page");
    cleanup();
    renderAt("/settings/plugins/market-data");
    expect(navLink("Plugins").getAttribute("aria-current")).toBe("page");
    expect(navLink("AI").getAttribute("aria-current")).toBeNull();
  });

  it("moves between sections without asking when nothing is unsaved", () => {
    renderAt("/settings/ai");
    expect(click(navLink("Advanced"))).toBe(true);
    expect(click(navLink("Workspace"))).toBe(true);
    expect(confirm).not.toHaveBeenCalled();
  });

  it("asks before leaving a section with unsaved edits, and stays when the answer is no", () => {
    renderAt("/settings/ai", true);
    expect(click(navLink("Market data"))).toBe(false);
    expect(confirm).toHaveBeenCalledWith(UNSAVED_EDITS_QUESTION);
  });

  it("goes on when the answer is yes", () => {
    confirm.mockReturnValue(true);
    renderAt("/settings/ai", true);
    expect(click(navLink("Plugins"))).toBe(true);
    expect(confirm).toHaveBeenCalledTimes(1);
  });

  it("asks before the TopBar's Workspace tab leaves the page with unsaved edits (#52)", () => {
    renderAt("/settings/advanced", true);
    expect(click(navLink("Workspace"))).toBe(false);
    expect(confirm).toHaveBeenCalledWith(UNSAVED_EDITS_QUESTION);
  });

  it("never asks for a link to the section already shown", () => {
    renderAt("/settings/ai", true);
    click(navLink("AI"));
    expect(confirm).not.toHaveBeenCalled();
  });

  it("asks before going from /settings to /settings/ai, a separate route that starts a new draft", () => {
    renderAt("/settings", true);
    expect(click(navLink("AI"))).toBe(false);
    expect(confirm).toHaveBeenCalledWith(UNSAVED_EDITS_QUESTION);
  });

  it("asks when the tab is closed or reloaded with unsaved edits, and not without", () => {
    const { unmount } = renderAt("/settings/ai", true);
    const event = new Event("beforeunload", { cancelable: true });
    window.dispatchEvent(event);
    expect(event.defaultPrevented).toBe(true);
    unmount();
    renderAt("/settings/ai", false);
    const after = new Event("beforeunload", { cancelable: true });
    window.dispatchEvent(after);
    expect(after.defaultPrevented).toBe(false);
  });
});
