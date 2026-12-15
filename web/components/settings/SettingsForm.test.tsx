import { describe, expect, it } from "vitest";
import { renderToStaticMarkup } from "react-dom/server";
import SettingsForm from "./SettingsForm";
import type { SettingView } from "../../lib/settingsForm";

// The Settings page's fields (ADR-0010, eodgooch/OpenTerminal#171), server-rendered to static markup like the
// other component tests here.

const settings: SettingView[] = [
  { name: "LLM_PROVIDER", tier: "setup", source: "default", editable: true, secret: false, value: "anthropic" },
  { name: "LLM_MODEL", tier: "setup", source: "default", editable: true, secret: false, value: null },
  { name: "ANTHROPIC_API_KEY", tier: "setup", source: "env", editable: false, secret: true, set: true, last4: "a1B2" },
  { name: "OLLAMA_API_KEY", tier: "setup", source: "default", editable: true, secret: true, set: false, last4: null },
  { name: "OLLAMA_BASE_URL", tier: "setup", source: "default", editable: true, secret: false, value: null },
  { name: "GROQ_API_KEY", tier: "setup", source: "stored", editable: true, secret: true, set: true, last4: "WXYZ" },
  { name: "FINNHUB_API_KEY", tier: "setup", source: "default", editable: true, secret: true, set: false, last4: null },
  { name: "OLLAMA_VISION_MODEL", tier: "advanced", source: "stored", editable: true, secret: false, value: "llava" },
];

const render = (draft = {}) =>
  renderToStaticMarkup(<SettingsForm settings={settings} draft={draft} onChange={() => {}} />);

/** The <input> or <select> for one Setting, found by its id. */
function control(html: string, name: string): string {
  const match = html.match(new RegExp(`<(input|select)[^>]*id="setting-${name}"[^>]*>`));
  if (!match) throw new Error(`no control for ${name}`);
  return match[0];
}

describe("SettingsForm", () => {
  it("shows an env-set key as set by environment, with its last 4 characters, and won't edit it", () => {
    const html = render();
    expect(html).toContain("set by environment · ••••a1B2");
    expect(control(html, "ANTHROPIC_API_KEY")).toContain("disabled");
  });

  it("shows the chosen provider's key field and hides the others", () => {
    const html = render({ LLM_PROVIDER: "groq" });
    expect(html).toContain('id="setting-GROQ_API_KEY"');
    expect(html).not.toContain('id="setting-ANTHROPIC_API_KEY"');
    expect(html).toContain("saved · ••••WXYZ");
    expect(control(html, "GROQ_API_KEY")).not.toContain("disabled");
  });

  it("asks for a base URL, not a key, for self-hosted Ollama", () => {
    const html = render({ LLM_PROVIDER: "ollama" });
    expect(html).toContain('id="setting-OLLAMA_BASE_URL"');
    expect(html).not.toContain('id="setting-OLLAMA_API_KEY"');
  });

  it("offers every Active Provider choice, including none", () => {
    const select = render().match(/<select[^>]*id="setting-LLM_PROVIDER"[\s\S]*?<\/select>/)?.[0] ?? "";
    for (const id of ["anthropic", "ollama-cloud", "ollama", "groq", "none"]) {
      expect(select).toContain(`value="${id}"`);
    }
  });

  it("never puts a secret into an input's value, and offers to clear a stored one", () => {
    const html = render({ LLM_PROVIDER: "groq" });
    expect(control(html, "GROQ_API_KEY")).toContain('type="password"');
    expect(control(html, "GROQ_API_KEY")).toContain('value=""');
    expect(html).toContain("Clear");
  });

  it("shows that a stored secret will be cleared on save", () => {
    const html = render({ LLM_PROVIDER: "groq", GROQ_API_KEY: null });
    expect(html).toContain("cleared when you save");
  });

  it("leaves Advanced Settings to the Advanced section, so the Setup Wizard never shows them", () => {
    for (const provider of ["anthropic", "ollama-cloud", "ollama", "groq", "none"]) {
      expect(render({ LLM_PROVIDER: provider })).not.toContain("setting-OLLAMA_VISION_MODEL");
    }
  });

  it("shows the Sign in with ChatGPT panel, not a key field, for OpenAI Codex", () => {
    const withSignIn = (draft: Record<string, string>) =>
      renderToStaticMarkup(
        <SettingsForm settings={settings} draft={draft} onChange={() => {}} providerSignIn={<div id="sign-in-panel" />} />
      );
    const html = withSignIn({ LLM_PROVIDER: "openai-codex" });
    expect(html).toContain('id="sign-in-panel"');
    expect(html.indexOf('id="setting-LLM_PROVIDER"')).toBeLessThan(html.indexOf('id="sign-in-panel"'));
    expect(html.indexOf('id="sign-in-panel"')).toBeLessThan(html.indexOf('id="setting-LLM_MODEL"'));
    expect(html).not.toMatch(/id="setting-(ANTHROPIC|OLLAMA|GROQ)_/);
    expect(withSignIn({ LLM_PROVIDER: "groq" })).not.toContain('id="sign-in-panel"');
  });

  it("always shows the Finnhub key, even with AI off", () => {
    const html = render({ LLM_PROVIDER: "none" });
    expect(html).toContain('id="setting-FINNHUB_API_KEY"');
    expect(html).not.toContain('id="setting-LLM_MODEL"');
  });

  it("shows only its AI part, or only its market data part, as the Settings page's sections (#51)", () => {
    const ai = renderToStaticMarkup(<SettingsForm settings={settings} draft={{}} onChange={() => {}} part="ai" />);
    expect(ai).toContain('id="setting-LLM_PROVIDER"');
    expect(ai).not.toContain('id="setting-FINNHUB_API_KEY"');
    const marketData = renderToStaticMarkup(
      <SettingsForm settings={settings} draft={{}} onChange={() => {}} part="market-data" />
    );
    expect(marketData).toContain('id="setting-FINNHUB_API_KEY"');
    expect(marketData).not.toContain('id="setting-LLM_PROVIDER"');
  });
});
