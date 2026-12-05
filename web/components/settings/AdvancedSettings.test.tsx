import { describe, expect, it } from "vitest";
import { renderToStaticMarkup } from "react-dom/server";
import AdvancedSettings from "./AdvancedSettings";
import type { SettingView } from "../../lib/settingsForm";

// Settings › Advanced (ADR-0010's second tier, #173), server-rendered to static markup like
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
];

const render = (draft = {}, list = settings) =>
  renderToStaticMarkup(<AdvancedSettings settings={list} draft={draft} onChange={() => {}} />);

/** The <input> or <select> for one Setting, found by its id. */
function control(html: string, name: string): string {
  const match = html.match(new RegExp(`<(input|select)[^>]*id="setting-${name}"[^>]*>`));
  if (!match) throw new Error(`no control for ${name}`);
  return match[0];
}

describe("AdvancedSettings", () => {
  it("is collapsed by default", () => {
    const details = render().match(/<details[^>]*>/)?.[0];
    expect(details).toBeDefined();
    expect(details).not.toContain("open");
    expect(render()).toMatch(/<summary[^>]*>[\s\S]*Advanced[\s\S]*<\/summary>/);
  });

  it("holds every Advanced Setting and no setup-tier one", () => {
    const html = render();
    for (const name of ["FALLBACK_LLM_PROVIDER", "OLLAMA_MODEL", "OLLAMA_VISION_MODEL", "GROQ_VISION_MODEL", "ANTHROPIC_BASE_URL"]) {
      expect(html).toContain(`id="setting-${name}"`);
    }
    expect(html).not.toContain('id="setting-LLM_PROVIDER"');
  });

  it("shows a value from env as set by environment, and won't edit it", () => {
    const html = render();
    expect(html).toContain("set by environment");
    expect(control(html, "OLLAMA_VISION_MODEL")).toContain("disabled");
    expect(control(html, "OLLAMA_VISION_MODEL")).toContain('value="llava-from-env"');
    expect(control(html, "GROQ_VISION_MODEL")).not.toContain("disabled");
  });

  it("offers each LLM Provider as the Fallback Provider, or none, but not 'AI off'", () => {
    const select = render().match(/<select[^>]*id="setting-FALLBACK_LLM_PROVIDER"[\s\S]*?<\/select>/)?.[0] ?? "";
    for (const id of ["", "anthropic", "ollama-cloud", "ollama", "groq"]) expect(select).toContain(`value="${id}"`);
    expect(select).not.toContain('value="none"');
  });

  it("shows the draft's Fallback Provider before it's saved", () => {
    const select = render({ FALLBACK_LLM_PROVIDER: "groq" }).match(/<select[^>]*id="setting-FALLBACK_LLM_PROVIDER"[\s\S]*?<\/select>/)?.[0] ?? "";
    expect(select).toMatch(/<option value="groq" selected="">/);
  });

  it("renders nothing when the server serves no Advanced Settings", () => {
    expect(render({}, settings.slice(0, 1))).toBe("");
  });
});
