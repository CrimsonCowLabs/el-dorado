// @vitest-environment happy-dom
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import SetupGuide from "./SetupGuide";
import { PLUGIN_SETTINGS_QUERY_KEY } from "../../lib/pluginSettings";

// A setup step's button on one of its Plugin's own routes (Plugin API 2.8.0, #124), pressed in
// the guide it is drawn in.

const fetchMock = vi.fn<typeof fetch>();
const assign = vi.fn();
let queryClient: QueryClient;

beforeEach(() => {
  vi.stubGlobal("fetch", fetchMock);
  vi.spyOn(window.location, "assign").mockImplementation(assign);
  queryClient = new QueryClient();
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
  fetchMock.mockReset();
  assign.mockReset();
});

const answer = (status: number, body: unknown) => fetchMock.mockResolvedValue(new Response(JSON.stringify(body), { status }));

function show(enabled = true) {
  render(
    <QueryClientProvider client={queryClient}>
      <SetupGuide
        pluginId="acme"
        enabled={enabled}
        guide={{ steps: [{ number: 1, text: "Sign in.", tick: "todo", action: { label: "Sign in with Acme", path: "/sign-in" } }], complete: false }}
      />
    </QueryClientProvider>
  );
  return screen.getByRole<HTMLButtonElement>("button", { name: "Sign in with Acme" });
}

describe("a setup step's action", () => {
  it("POSTs this page's origin to the plugin's own route and opens the https page it answers with", async () => {
    answer(200, { url: "https://acme.example/authorize?state=acme.1" });
    fireEvent.click(show());
    await waitFor(() => expect(assign).toHaveBeenCalledWith("https://acme.example/authorize?state=acme.1"));
    const [path, init] = fetchMock.mock.calls[0];
    expect(path).toBe("/api/plugins/acme/sign-in");
    expect(init?.method).toBe("POST");
    expect(JSON.parse(String(init?.body))).toEqual({ origin: window.location.origin });
  });

  it("asks for the plugins again when there is no page to open", async () => {
    const invalidate = vi.spyOn(queryClient, "invalidateQueries");
    answer(200, {});
    fireEvent.click(show());
    await waitFor(() => expect(invalidate).toHaveBeenCalledWith({ queryKey: PLUGIN_SETTINGS_QUERY_KEY }));
    expect(assign).not.toHaveBeenCalled();
  });

  it("shows a refusal in the plugin's words, and can be pressed again", async () => {
    answer(400, { error: "Open El Dorado on localhost." });
    const button = show();
    fireEvent.click(button);
    expect((await screen.findByRole("alert")).textContent).toBe("Open El Dorado on localhost.");
    expect(button.disabled).toBe(false);
  });

  it("never opens a page that isn't https", async () => {
    answer(200, { url: "javascript:alert(1)" });
    fireEvent.click(show());
    expect((await screen.findByRole("alert")).textContent).toMatch(/can't be opened/);
    expect(assign).not.toHaveBeenCalled();
  });

  it("waits while the plugin is switched off", () => {
    expect(show(false).disabled).toBe(true);
    expect(screen.getByText("Switch the plugin on first.")).toBeTruthy();
  });
});
