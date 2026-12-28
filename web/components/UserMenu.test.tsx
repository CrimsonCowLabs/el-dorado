// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { usePathname, useRouter } from "next/navigation";
import { useDisabledPlugins } from "../lib/pluginAvailability";
import { registerPluginPage } from "../lib/pluginPages";
import { useTerminal } from "../store/terminal";
import { LeaveGuardContext } from "./leaveGuard";
import { useWebPluginsLoaded } from "./useShownPluginPages";
import UserMenu, { NARROW_QUERY } from "./UserMenu";

// The TopBar's user menu (#52, ADR-0018): opened by click or keyboard, closed by Esc or a click
// outside, holding Plugins, Tour, Command Palette and Sign out, and the page tabs when narrow.

vi.mock("next/navigation", () => ({ usePathname: vi.fn(), useRouter: vi.fn() }));

const push = vi.fn();

function stubWidth(narrow: boolean) {
  vi.stubGlobal(
    "matchMedia",
    vi.fn((query: string) => ({
      matches: query === NARROW_QUERY && narrow,
      addEventListener: vi.fn(),
      removeEventListener: vi.fn(),
    }))
  );
}

function renderAt(
  pathname: string,
  {
    guard = () => true,
    newTourSteps = false,
    admin = true,
  }: { guard?: () => boolean; newTourSteps?: boolean; admin?: boolean } = {}
) {
  vi.mocked(usePathname).mockReturnValue(pathname);
  return render(
    <LeaveGuardContext.Provider value={guard}>
      <p>outside</p>
      <UserMenu username="aaron" admin={admin} newTourSteps={newTourSteps} />
    </LeaveGuardContext.Provider>
  );
}

const menuButton = () => screen.getByRole("button", { name: /aaron/ });
const menu = () => screen.queryByRole("menu");
const item = (name: string | RegExp) => screen.getByRole("menuitem", { name });
const itemNames = () => screen.getAllByRole("menuitem").map((el) => el.textContent);

describe("UserMenu", () => {
  beforeEach(() => {
    vi.mocked(useRouter).mockReturnValue({ push } as unknown as ReturnType<typeof useRouter>);
    stubWidth(false);
    useTerminal.setState({ commandOpen: false, tourOpen: false });
  });
  afterEach(() => {
    cleanup();
    vi.unstubAllGlobals();
    push.mockReset();
  });

  it("sits under the signed-in username, closed", () => {
    renderAt("/");
    expect(menuButton().textContent).toContain("aaron");
    expect(menuButton().getAttribute("aria-expanded")).toBe("false");
    expect(menu()).toBeNull();
  });

  it("holds no Plugins or Users for a User who isn't an Admin (#64, #67)", () => {
    renderAt("/", { admin: false });
    fireEvent.click(menuButton());
    expect(itemNames()).toEqual(["Tour", "Command Palette ⌘K", "Sign out"]);
  });

  it("opens on click with Plugins, Users, Tour, Command Palette and Sign out, focusing the first", () => {
    renderAt("/");
    fireEvent.click(menuButton());
    expect(menuButton().getAttribute("aria-expanded")).toBe("true");
    expect(itemNames()).toEqual(["Plugins", "Users", "Tour", "Command Palette ⌘K", "Sign out"]);
    expect(item("Plugins").getAttribute("href")).toBe("/settings/plugins");
    expect(item("Users").getAttribute("href")).toBe("/settings/users");
    expect(document.activeElement).toBe(item("Plugins"));
  });

  it("opens from the keyboard and moves between items with the arrow keys", () => {
    renderAt("/");
    fireEvent.keyDown(menuButton(), { key: "ArrowDown" });
    expect(document.activeElement).toBe(item("Plugins"));
    fireEvent.keyDown(menu()!, { key: "ArrowDown" });
    expect(document.activeElement).toBe(item("Users"));
    fireEvent.keyDown(menu()!, { key: "End" });
    expect(document.activeElement).toBe(item("Sign out"));
    fireEvent.keyDown(menu()!, { key: "ArrowDown" });
    expect(document.activeElement).toBe(item("Plugins"));
    cleanup();

    renderAt("/");
    fireEvent.keyDown(menuButton(), { key: "ArrowUp" });
    expect(document.activeElement).toBe(item("Sign out"));
  });

  it("closes on Esc, giving focus back to its button", () => {
    renderAt("/");
    fireEvent.click(menuButton());
    fireEvent.keyDown(menu()!, { key: "Escape" });
    expect(menu()).toBeNull();
    expect(document.activeElement).toBe(menuButton());
  });

  it("closes on a click outside it, and not on one inside", () => {
    renderAt("/");
    fireEvent.click(menuButton());
    fireEvent.mouseDown(menu()!);
    expect(menu()).not.toBeNull();
    fireEvent.mouseDown(screen.getByText("outside"));
    expect(menu()).toBeNull();
  });

  it("signs out by posting to /auth/sign-out, as ⏻ did", () => {
    renderAt("/");
    fireEvent.click(menuButton());
    const signOut = item("Sign out");
    expect(signOut.getAttribute("type")).toBe("submit");
    const form = signOut.closest("form")!;
    expect(form.getAttribute("method")).toBe("post");
    expect(form.getAttribute("action")).toBe("/auth/sign-out");
  });

  it("opens the Command Palette", () => {
    renderAt("/settings/ai");
    fireEvent.click(menuButton());
    fireEvent.click(item(/Command Palette/));
    expect(useTerminal.getState().commandOpen).toBe(true);
    expect(menu()).toBeNull();
  });

  it("starts the Tour on the Workspace", () => {
    renderAt("/");
    fireEvent.click(menuButton());
    fireEvent.click(item("Tour"));
    expect(useTerminal.getState().tourOpen).toBe(true);
    expect(push).not.toHaveBeenCalled();
  });

  it("takes the Tour from another page by going to the Workspace, asking first", () => {
    const guard = vi.fn(() => false);
    renderAt("/settings/ai", { guard });
    fireEvent.click(menuButton());
    fireEvent.click(item("Tour"));
    expect(guard).toHaveBeenCalled();
    expect(useTerminal.getState().tourOpen).toBe(false);
    expect(push).not.toHaveBeenCalled();

    guard.mockReturnValue(true);
    fireEvent.click(item("Tour"));
    expect(useTerminal.getState().tourOpen).toBe(true);
    expect(push).toHaveBeenCalledWith("/");
  });

  it("asks before Plugins leaves a page with unsaved edits", () => {
    const guard = vi.fn(() => false);
    renderAt("/settings/ai", { guard });
    fireEvent.click(menuButton());
    expect(fireEvent.click(item("Plugins"), { button: 0 })).toBe(false);
    expect(guard).toHaveBeenCalled();
  });

  it("shows the new tour steps hint on its button and its Tour item", () => {
    renderAt("/", { newTourSteps: true });
    expect(menuButton().getAttribute("title")).toContain("new steps");
    fireEvent.click(menuButton());
    expect(item(/Tour/).textContent).toContain("new steps");
  });

  it("holds the page tabs too when narrow, the current one marked", async () => {
    stubWidth(true);
    renderAt("/accounts");
    await act(async () => {});
    fireEvent.click(menuButton());
    expect(itemNames()).toEqual(["Workspace", "Accounts", "Settings", "Plugins", "Users", "Tour", "Command Palette ⌘K", "Sign out"]);
    expect(item("Accounts").getAttribute("aria-current")).toBe("page");
    expect(item("Workspace").getAttribute("href")).toBe("/");
    expect(item("Settings").getAttribute("href")).toBe("/settings");
  });

  // A Plugin page's tab folds with the others (Plugin API 2.12.0, ADR-0027, #146).
  it("holds a switched-on Plugin page's tab too when narrow, marked on its views", async () => {
    registerPluginPage({ pluginId: "example", label: "Proverbs", component: () => null });
    useWebPluginsLoaded.setState({ loaded: true });
    useDisabledPlugins.setState({ disabled: new Set() });
    stubWidth(true);
    renderAt("/p/example/topic/risk");
    await act(async () => {});
    fireEvent.click(menuButton());
    expect(itemNames().slice(0, 4)).toEqual(["Workspace", "Accounts", "Settings", "Proverbs"]);
    expect(item("Proverbs").getAttribute("href")).toBe("/p/example");
    expect(item("Proverbs").getAttribute("aria-current")).toBe("page");
    useDisabledPlugins.setState({ disabled: undefined });
  });
});
