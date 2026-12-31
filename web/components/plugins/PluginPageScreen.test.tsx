// @vitest-environment happy-dom
import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import type { PluginPageProps } from "@crimsoncowlabs/el-dorado-plugin-api";
import type { LoadedPluginPage } from "../../lib/pluginPages";
import { PluginPageBody } from "./PluginPageScreen";

// What a Plugin page URL shows (Plugin API 2.12.0, ADR-0027, #146).

vi.mock("next/navigation", () => ({ usePathname: vi.fn(), useRouter: vi.fn(() => ({ push: vi.fn(), prefetch: vi.fn() })) }));

function Views({ path, query, href, navigate, Link }: PluginPageProps) {
  return (
    <div>
      <p>view: {path.join("/") || "home"}</p>
      <p>sort: {query.get("sort") ?? "none"}</p>
      <p>href: {href("/topic/risk")}</p>
      <Link to="/topic/trend">Trend</Link>
      <button onClick={() => navigate("/topic/crowd?sort=new")}>crowd</button>
      <button onClick={() => navigate("/", { replace: true })}>home</button>
    </div>
  );
}

function Broken(): never {
  throw new Error("no data");
}

const page = (component: LoadedPluginPage["component"]): LoadedPluginPage => ({ pluginId: "example", label: "Proverbs", component });

type Options = { pages?: LoadedPluginPage[] | undefined; pluginId?: string; path?: string[]; search?: string; disabled?: ReadonlySet<string> | undefined; admin?: boolean };

function show(options: Options = {}) {
  const pages = "pages" in options ? options.pages : [page(Views)];
  const { pluginId = "example", path = [], search = "", admin = true } = options;
  // Passed as undefined, it means the page doesn't know yet which Plugins are switched off.
  const disabled = "disabled" in options ? options.disabled : new Set<string>();
  const navigate = vi.fn();
  const view = render(<PluginPageBody pluginId={pluginId} path={path} search={search} pages={pages} disabled={disabled} admin={admin} navigate={navigate} />);
  return { navigate, ...view };
}

describe("PluginPageBody", () => {
  afterEach(cleanup);

  it("draws the page with the rest of the path and the query", () => {
    show({ path: ["topic", "risk"], search: "sort=new" });
    expect(screen.getByText("view: topic/risk")).toBeTruthy();
    expect(screen.getByText("sort: new")).toBeTruthy();
    expect(screen.getByText("href: /p/example/topic/risk")).toBeTruthy();
  });

  it("links to and moves between its own views under /p/<plugin id>", () => {
    const { navigate } = show();
    expect(screen.getByRole("link", { name: "Trend" }).getAttribute("href")).toBe("/p/example/topic/trend");
    fireEvent.click(screen.getByRole("button", { name: "crowd" }));
    expect(navigate).toHaveBeenLastCalledWith("/p/example/topic/crowd?sort=new", false);
    fireEvent.click(screen.getByRole("button", { name: "home" }));
    expect(navigate).toHaveBeenLastCalledWith("/p/example", true);
  });

  it("says when no Plugin has a page at the URL", () => {
    show({ pluginId: "nothing" });
    expect(screen.getByRole("heading").textContent).toBe("No such page");
    expect(screen.getByText(/No Plugin in this El Dorado has a page at \/p\/nothing/)).toBeTruthy();
  });

  it("waits to say anything until the Plugins' web entries have run", () => {
    show({ pages: undefined });
    expect(screen.getByRole("heading").textContent).toBe("Loading…");
  });

  it("waits to draw the page until it knows whether its Plugin is switched on", () => {
    show({ disabled: undefined });
    expect(screen.queryByText(/view:/)).toBeNull();
    expect(screen.getByText("Loading…")).toBeTruthy();
  });

  it("says the Plugin is switched off in place of its page, with the way to switch it on for an Admin", () => {
    show({ disabled: new Set(["example"]) });
    expect(screen.queryByText(/view:/)).toBeNull();
    expect(screen.getByText(/Plugin, example, is switched off/)).toBeTruthy();
    expect(screen.getByRole("link", { name: "Switch it on in Settings" }).getAttribute("href")).toBe("/settings/plugins/example");
    cleanup();
    show({ disabled: new Set(["example"]), admin: false });
    expect(screen.getByText(/An Admin can switch it on in Settings\./)).toBeTruthy();
    expect(screen.queryByRole("link")).toBeNull();
  });

  it("shows an error in place of a page that throws", () => {
    const error = vi.spyOn(console, "error").mockImplementation(() => {});
    show({ pages: [page(Broken)] });
    expect(screen.getByRole("alert").textContent).toContain("Proverbs failed: no data");
    expect(error).toHaveBeenCalledWith(expect.stringContaining('"example" Plugin\'s page failed'), expect.anything(), expect.anything());
    error.mockRestore();
  });
});
