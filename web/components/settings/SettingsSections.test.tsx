// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { usePathname } from "next/navigation";
import SettingsShell from "./SettingsShell";
import { AdvancedSection } from "./SettingsSections";
import { apiGet, apiPut } from "../../lib/api";
import { UNSAVED_EDITS_QUESTION } from "../../lib/pluginsPage";
import type { SettingView } from "../../lib/settingsForm";

// A Settings page section with a draft (#51), in the page's frame against a stubbed API: the
// draft-and-save footer works as the modal's did, and the nav asks before leaving unsaved edits.

vi.mock("next/navigation", () => ({ usePathname: vi.fn(), useRouter: () => ({ push: vi.fn() }) }));
vi.mock("../../lib/api", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../../lib/api")>()),
  apiGet: vi.fn(),
  apiPut: vi.fn(),
}));

const settings: SettingView[] = [
  { name: "LLM_PROVIDER", tier: "setup", source: "default", editable: true, secret: false, value: "anthropic" },
  { name: "OLLAMA_MODEL", tier: "advanced", source: "default", editable: true, secret: false, value: null },
];

async function renderAdvanced() {
  vi.mocked(usePathname).mockReturnValue("/settings/advanced");
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  render(
    <QueryClientProvider client={client}>
      <SettingsShell>
        <AdvancedSection />
      </SettingsShell>
    </QueryClientProvider>
  );
  return (await screen.findByLabelText("Ollama model", { exact: false })) as HTMLInputElement;
}

const navLink = (name: string) => screen.getByRole("link", { name });
const button = (name: string) => screen.getByRole("button", { name }) as HTMLButtonElement;

describe("a Settings page section with a draft", () => {
  let confirm: ReturnType<typeof vi.fn>;
  beforeEach(() => {
    confirm = vi.fn(() => false);
    vi.stubGlobal("confirm", confirm);
    // The TopBar's signed-in username (#52) never answers here.
    vi.stubGlobal("fetch", vi.fn(() => new Promise<Response>(() => {})));
    // Only the section's settings answer; the TopBar's status and version (#52) never do.
    vi.mocked(apiGet).mockImplementation((path: string) =>
      path === "/api/settings" ? Promise.resolve({ settings }) : new Promise(() => {})
    );
  });
  afterEach(() => {
    cleanup();
    vi.unstubAllGlobals();
    vi.clearAllMocks();
  });

  it("asks before another section once a field is edited, and not after Discard", async () => {
    const field = await renderAdvanced();
    expect(button("Save").disabled).toBe(true);
    fireEvent.click(navLink("AI"), { button: 0 });
    expect(confirm).not.toHaveBeenCalled();

    fireEvent.change(field, { target: { value: "llama3" } });
    expect(button("Save").disabled).toBe(false);
    expect(fireEvent.click(navLink("AI"), { button: 0 })).toBe(false);
    expect(confirm).toHaveBeenCalledWith(UNSAVED_EDITS_QUESTION);

    confirm.mockClear();
    fireEvent.click(button("Discard"));
    expect(field.value).toBe("");
    expect(fireEvent.click(navLink("AI"), { button: 0 })).toBe(true);
    expect(confirm).not.toHaveBeenCalled();
  });

  it("saves only what changed, confirms it, and stops asking", async () => {
    const saved: SettingView[] = settings.map((s) =>
      s.name === "OLLAMA_MODEL" ? { ...s, source: "stored", value: "llama3" } : s
    );
    vi.mocked(apiPut).mockResolvedValue({ settings: saved });
    const field = await renderAdvanced();
    fireEvent.change(field, { target: { value: "llama3" } });
    fireEvent.click(button("Save"));
    await screen.findByText("✓ Settings saved");
    expect(apiPut).toHaveBeenCalledWith("/api/settings", { OLLAMA_MODEL: "llama3" });
    expect(field.value).toBe("llama3");
    expect(fireEvent.click(navLink("Profile"), { button: 0 })).toBe(true);
    await waitFor(() => expect(confirm).not.toHaveBeenCalled());
  });
});
