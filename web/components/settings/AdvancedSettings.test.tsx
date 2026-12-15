import { describe, expect, it } from "vitest";
import { renderToStaticMarkup } from "react-dom/server";
import AdvancedSettings from "./AdvancedSettings";
import type { SettingView } from "../../lib/settingsForm";

// Advanced Settings (ADR-0010's second tier, eodgooch/OpenTerminal#173): the server's in Settings › Advanced, and the
// User's own LLM Provider's under Settings › AI (#69), server-rendered to static markup like
// the other component tests here.

const advanced = (name: string, value: string | null, source: SettingView["source"] = "default"): SettingView => ({
  name,
  tier: "advanced",
  source,
  editable: source !== "env",
  secret: false,
  value,
});

const settings: SettingView[] = [
  { name: "LLM_PROVIDER", tier: "setup", source: "default", editable: true, secret: false, value: "anthropic" },
  advanced("FALLBACK_LLM_PROVIDER", null),
  advanced("OLLAMA_MODEL", null),
  advanced("OLLAMA_VISION_MODEL", "llava-from-env", "env"),
  advanced("GROQ_VISION_MODEL", "qwen/qwen3.8-27b", "stored"),
  advanced("ANTHROPIC_BASE_URL", null),
  { name: "BARGO_API_KEY", tier: "advanced", source: "stored", editable: true, secret: true, set: true, last4: "Q7zX" },
  advanced("SHARED_AI", "false"),
];

const render = (draft = {}, list = settings, part: "server" | "ai" = "server") =>
  renderToStaticMarkup(<AdvancedSettings part={part} settings={list} draft={draft} onChange={() => {}} />);
const renderAi = (draft = {}) => render(draft, settings, "ai");

/** The <input> or <select> for one Setting, found by its id. */
function control(html: string, name: string): string {
  const match = html.match(new RegExp(`<(input|select)[^>]*id="setting-${name}"[^>]*>`));
  if (!match) throw new Error(`no control for ${name}`);
  return match[0];
}

describe("AdvancedSettings", () => {
  it("shows its fields open under an Advanced heading, as its own Settings section (#51)", () => {
    const html = render();
    expect(html).not.toContain("<details");
    expect(html).toMatch(/<h3[^>]*>Advanced<\/h3>/);
  });

  it("holds the server's Advanced Settings in Settings › Advanced, and no setup-tier or LLM Provider one (#69)", () => {
    const html = render();
    for (const name of ["SHARED_AI", "BARGO_API_KEY"]) expect(html).toContain(`id="setting-${name}"`);
    for (const name of ["LLM_PROVIDER", "FALLBACK_LLM_PROVIDER", "OLLAMA_MODEL", "OLLAMA_VISION_MODEL", "GROQ_VISION_MODEL", "ANTHROPIC_BASE_URL"]) {
      expect(html).not.toContain(`id="setting-${name}"`);
    }
  });

  it("holds the User's own LLM Provider's under Settings › AI, and none of the server's (#69)", () => {
    const html = renderAi();
    for (const name of ["FALLBACK_LLM_PROVIDER", "OLLAMA_MODEL", "OLLAMA_VISION_MODEL", "GROQ_VISION_MODEL", "ANTHROPIC_BASE_URL"]) {
      expect(html).toContain(`id="setting-${name}"`);
    }
    for (const name of ["LLM_PROVIDER", "SHARED_AI", "BARGO_API_KEY"]) expect(html).not.toContain(`id="setting-${name}"`);
  });

  it("offers Shared AI off or on", () => {
    const select = render().match(/<select[^>]*id="setting-SHARED_AI"[\s\S]*?<\/select>/)?.[0] ?? "";
    expect(select).toContain('value="false"');
    expect(select).toContain('value="true"');
  });

  it("shows a value from env as set by environment, and won't edit it", () => {
    const html = renderAi();
    expect(html).toContain("set by environment");
    expect(control(html, "OLLAMA_VISION_MODEL")).toContain("disabled");
    expect(control(html, "OLLAMA_VISION_MODEL")).toContain('value="llava-from-env"');
    expect(control(html, "GROQ_VISION_MODEL")).not.toContain("disabled");
  });

  it("shows the Bargo key write-only, by label, and one from env as set by environment", () => {
    const html = render();
    expect(html).toContain("Bargo API key");
    expect(control(html, "BARGO_API_KEY")).toContain('type="password"');
    expect(control(html, "BARGO_API_KEY")).not.toContain("value=\"Q7zX");
    expect(html).toContain("••••Q7zX");

    const fromEnv = settings.map((s) => (s.name === "BARGO_API_KEY" ? { ...s, source: "env" as const, editable: false } : s));
    const envHtml = render({}, fromEnv);
    expect(control(envHtml, "BARGO_API_KEY")).toContain("disabled");
    expect(envHtml).toContain("set by environment · ••••Q7zX");
  });

  it("offers each LLM Provider as the Fallback Provider, or none, but not 'AI off'", () => {
    const select = renderAi().match(/<select[^>]*id="setting-FALLBACK_LLM_PROVIDER"[\s\S]*?<\/select>/)?.[0] ?? "";
    for (const id of ["", "anthropic", "ollama-cloud", "ollama", "groq", "openai-codex"]) expect(select).toContain(`value="${id}"`);
    expect(select).not.toContain('value="none"');
  });

  it("shows the draft's Fallback Provider before it's saved", () => {
    const select = renderAi({ FALLBACK_LLM_PROVIDER: "groq" }).match(/<select[^>]*id="setting-FALLBACK_LLM_PROVIDER"[\s\S]*?<\/select>/)?.[0] ?? "";
    expect(select).toMatch(/<option value="groq" selected="">/);
  });

  it("renders nothing when the server serves no Advanced Settings", () => {
    expect(render({}, settings.slice(0, 1))).toBe("");
  });
});
