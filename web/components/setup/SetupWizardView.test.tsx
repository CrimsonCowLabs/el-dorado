import { describe, expect, it } from "vitest";
import { renderToStaticMarkup } from "react-dom/server";
import SetupWizardView, { type SetupWizardViewProps } from "./SetupWizardView";
import { ADVANCED_FIELDS, type SettingView } from "../../lib/settingsForm";

// The Setup Wizard's steps (ADR-0010, eodgooch/OpenTerminal#174), server-rendered to static markup like the
// other component tests here.

const settings: SettingView[] = [
  { name: "LLM_PROVIDER", tier: "setup", source: "default", editable: true, secret: false, value: "anthropic" },
  { name: "LLM_MODEL", tier: "setup", source: "default", editable: true, secret: false, value: null },
  { name: "ANTHROPIC_API_KEY", tier: "setup", source: "env", editable: false, secret: true, set: true, last4: "a1B2" },
  { name: "OLLAMA_BASE_URL", tier: "setup", source: "default", editable: true, secret: false, value: null },
  { name: "GROQ_API_KEY", tier: "setup", source: "default", editable: true, secret: true, set: false, last4: null },
  { name: "FINNHUB_API_KEY", tier: "setup", source: "stored", editable: true, secret: true, set: true, last4: "WXYZ" },
  { name: "ANTHROPIC_BASE_URL", tier: "advanced", source: "default", editable: true, secret: false, value: null },
  { name: "OLLAMA_MODEL", tier: "advanced", source: "default", editable: true, secret: false, value: null },
];

const noop = () => {};
const render = (overrides: Partial<SetupWizardViewProps>) =>
  renderToStaticMarkup(
    <SetupWizardView
      step="welcome"
      settings={settings}
      draft={{}}
      onChange={noop}
      provider="anthropic"
      aiSkipped={false}
      onNext={noop}
      onBack={noop}
      onSkip={noop}
      onSkipAi={noop}
      {...overrides}
    />
  );

/** The markup's text, without its tags. */
const text = (html: string) => html.replace(/<[^>]+>/g, "");

/** The buttons' labels, in order. */
function buttons(html: string): string[] {
  return [...html.matchAll(/<button[^>]*>([^<]*)<\/button>/g)].map((m) => m[1]);
}

describe("SetupWizardView", () => {
  it("opens as a modal dialog, with a submit button so Enter moves on, and says Esc skips", () => {
    const html = render({ step: "welcome" });
    expect(html).toContain('role="dialog"');
    expect(html).toContain('aria-modal="true"');
    expect(html).toContain("Welcome to El Dorado");
    expect(html).toMatch(/<button type="submit"[^>]*>Get started<\/button>/);
    expect(html).toContain("Esc to skip setup");
    expect(buttons(html)).toEqual(["Skip setup", "Get started"]);
  });

  it("offers the LLM Provider choice and Skip AI for now", () => {
    const html = render({ step: "provider" });
    expect(html).toContain('id="setting-LLM_PROVIDER"');
    expect(html).toContain("None (AI off)");
    expect(buttons(html)).toContain("Skip AI for now");
    expect(buttons(html)).toContain("Back");
  });

  it("asks for the provider's key and model with Test connection, showing an env-set key as set by environment", () => {
    const html = render({ step: "connection", connectionTest: <span>TEST-CONNECTION</span> });
    expect(html).toContain('id="setting-ANTHROPIC_API_KEY"');
    expect(html).toContain("set by environment · ••••a1B2");
    expect(html).toContain('id="setting-LLM_MODEL"');
    expect(html).toContain("TEST-CONNECTION");
    expect(html).not.toContain('id="setting-GROQ_API_KEY"');
  });

  it("offers OpenAI Codex as an LLM Provider (eodgooch/OpenTerminal#242)", () => {
    const html = render({ step: "provider" });
    expect(html).toContain('value="openai-codex"');
    expect(html).toContain("OpenAI Codex (sign in with ChatGPT)");
  });

  it("shows the ChatGPT sign-in panel in place of a key for OpenAI Codex, with the model and Test connection (eodgooch/OpenTerminal#242)", () => {
    const signIn = <span>CHATGPT-SIGN-IN</span>;
    const html = render({
      step: "connection",
      provider: "openai-codex",
      providerSignIn: signIn,
      connectionTest: <span>TEST-CONNECTION</span>,
    });
    expect(html).toContain("CHATGPT-SIGN-IN");
    expect(html).toContain('id="setting-LLM_MODEL"');
    expect(html).toContain("TEST-CONNECTION");
    expect(html).not.toMatch(/id="setting-[A-Z_]+_API_KEY"/);
    expect(html.indexOf("CHATGPT-SIGN-IN")).toBeLessThan(html.indexOf('id="setting-LLM_MODEL"'));
    // Other providers keep their key field and never show the panel.
    const anthropic = render({ step: "connection", providerSignIn: signIn });
    expect(anthropic).not.toContain("CHATGPT-SIGN-IN");
    expect(anthropic).toContain('id="setting-ANTHROPIC_API_KEY"');
  });

  it("asks for a base URL for self-hosted Ollama", () => {
    const html = render({ step: "connection", provider: "ollama" });
    expect(html).toContain('id="setting-OLLAMA_BASE_URL"');
  });

  it("never shows an Advanced Setting on any step", () => {
    for (const step of ["welcome", "provider", "connection", "finnhub", "done"] as const) {
      for (const provider of ["anthropic", "ollama"]) {
        const html = render({ step, provider });
        for (const name of ADVANCED_FIELDS) expect(html).not.toContain(`id="setting-${name}"`);
      }
    }
  });

  it("asks for the optional Finnhub key", () => {
    const html = render({ step: "finnhub" });
    expect(html).toContain('id="setting-FINNHUB_API_KEY"');
    expect(html).toContain("saved · ••••WXYZ");
  });

  it("counts steps without the connection step when AI is skipped", () => {
    expect(render({ step: "finnhub", aiSkipped: true })).toContain("Step 3 of 4");
    expect(render({ step: "finnhub" })).toContain("Step 4 of 5");
  });

  it("ends with pointers and Finish", () => {
    const html = render({ step: "done" });
    expect(html).toContain("Here’s what you can do");
    expect(html).toContain("Add a portfolio");
    expect(html).toContain("The chart");
    expect(html).toContain("Ask the AI");
    expect(buttons(html)).toEqual(["Take the tour", "Back", "Finish"]);
  });

  it("points to the Plugins command, naming the installed Plugins, only when one is installed (eodgooch/OpenTerminal#255)", () => {
    const plugins = [
      { id: "tastytrade", enabled: false },
      { id: "paper-broker", enabled: false },
    ];
    const html = render({ step: "done", plugins });
    expect(text(html)).toContain(
      "Add-ons such as tastytrade and paper broker are off until you switch them on: press Ctrl+K (⌘K on a Mac) and run Plugins."
    );
    // The wizard gains no Plugin steps or buttons (ADR-0010).
    expect(buttons(html)).toEqual(["Take the tour", "Back", "Finish"]);
    for (const none of [render({ step: "done" }), render({ step: "done", plugins: [] })]) {
      expect(text(none)).not.toContain("Add-ons");
      expect(text(none)).not.toContain("run Plugins");
    }
  });

  it("still points to the Plugins command when every installed Plugin is already on", () => {
    const html = render({ step: "done", plugins: [{ id: "example", enabled: true }] });
    expect(text(html)).toContain(
      "Add-ons such as example are switched on and off with the Plugins command: press Ctrl+K (⌘K on a Mac) and run Plugins."
    );
  });

  it("shows Take the tour as a disabled placeholder until the Tour wires it up, then offers it or Not now", () => {
    const placeholder = render({ step: "done" });
    expect(placeholder).toMatch(/<button type="button"[^>]*disabled=""[^>]*>Take the tour<\/button>/);
    expect(placeholder).toContain("coming soon");
    const wired = render({ step: "done", onTakeTour: noop });
    expect(wired).not.toMatch(/disabled=""[^>]*>Take the tour/);
    expect(buttons(wired)).toEqual(["Take the tour", "Back", "Not now"]);
  });

  it("points to Settings for the AI when it was skipped, linking the Settings page's AI section (#51)", () => {
    const html = render({ step: "done", aiSkipped: true });
    expect(html).toMatch(/set up an LLM Provider in <a [^>]*href="\/settings\/ai"[^>]*>Settings<\/a>/);
  });

  it("names the Settings page on the welcome step", () => {
    expect(render({ step: "welcome" })).toContain("on the Settings page (its tab in the top bar)");
  });

  it("shows a save error, and a failed connection test as a warning that doesn't block Next", () => {
    expect(render({ step: "finnhub", saveError: "boom" })).toContain("Couldn&#x27;t save: boom");
    const html = render({ step: "connection", testWarning: "The connection test failed." });
    expect(html).toContain("⚠ The connection test failed.");
    expect(html).toMatch(/<button type="submit"[^>]*>Next<\/button>/);
    expect(html).not.toMatch(/<button type="submit"[^>]*disabled/);
  });

  it("waits for the settings before a step with fields can move on", () => {
    const html = render({ step: "provider", settings: undefined });
    expect(html).toContain("Loading settings…");
    expect(html).toMatch(/<button type="submit"[^>]*disabled/);
  });
});

describe("SetupWizardView for a User who isn't an Admin (#64, #69, ADR-0021)", () => {
  const user = (overrides: Partial<SetupWizardViewProps>) => render({ admin: false, settings: [], ...overrides });

  it("welcomes them to set up their own AI, but not the server's market data", () => {
    const html = user({ step: "welcome" });
    expect(text(html)).toContain("your own AI assistant");
    expect(text(html)).toContain("Market data is set up by an Admin");
    expect(html).toContain("Step 1 of 4");
    expect(text(html)).not.toContain("A few quick steps set up");
  });

  it("ends with pointers, pointing to Settings when they skipped AI, but no Plugins command", () => {
    const html = user({ step: "done", aiSkipped: true, plugins: [{ id: "tastytrade", enabled: false }] });
    expect(html).toContain("Step 3 of 3");
    expect(text(html)).toContain("Ask the AI");
    expect(text(html)).toContain("set up an LLM Provider");
    expect(text(html)).not.toContain("run Plugins");
  });
});
