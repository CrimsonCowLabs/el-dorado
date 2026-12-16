import { describe, expect, it } from "vitest";
import { renderToStaticMarkup } from "react-dom/server";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import DraftPanel from "./DraftPanel";
import { SETTINGS_QUERY_KEY, type SettingView } from "../../lib/settingsForm";
import type { SettingsItemId } from "../../lib/settingsBoard";

// The panel of a Settings item whose Settings save with PUT /api/settings (#85), server-rendered
// to static markup from a filled cache like the other component tests here. Its fields are those
// the Settings page's AI, Market data, Brokers and Advanced sections showed (ADR-0010,
// eodgooch/OpenTerminal#171, #173, #64, #69), now one item each. Saving, the status line and the
// leave guard are in SettingsPanels.test.tsx.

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
  { name: "LLM_MODEL", tier: "setup", source: "default", editable: true, secret: false, value: null },
  { name: "ANTHROPIC_API_KEY", tier: "setup", source: "env", editable: false, secret: true, set: true, last4: "a1B2" },
  { name: "OLLAMA_API_KEY", tier: "setup", source: "default", editable: true, secret: true, set: false, last4: null },
  { name: "OLLAMA_BASE_URL", tier: "setup", source: "default", editable: true, secret: false, value: null },
  { name: "GROQ_API_KEY", tier: "setup", source: "stored", editable: true, secret: true, set: true, last4: "WXYZ" },
  { name: "FINNHUB_API_KEY", tier: "setup", source: "default", editable: true, secret: true, set: false, last4: null },
  advanced("FALLBACK_LLM_PROVIDER", null),
  advanced("OLLAMA_MODEL", null),
  advanced("OLLAMA_VISION_MODEL", "llava-from-env", "env"),
  advanced("GROQ_VISION_MODEL", "qwen/qwen3.8-27b", "stored"),
  advanced("ANTHROPIC_BASE_URL", null),
  { name: "BARGO_API_KEY", tier: "advanced", source: "stored", editable: true, secret: true, set: true, last4: "Q7zX" },
  advanced("SHARED_AI", "false"),
  advanced("TRADING_ENABLED", "true"),
  { name: "ELDORADO_LICENSE_KEY", tier: "plugins", source: "default", editable: true, secret: true, set: false, last4: null },
];

/** An item's panel, with GET /api/settings answered by `list` and the saved provider `provider`. */
function render(id: SettingsItemId, { list = settings, provider }: { list?: SettingView[]; provider?: string } = {}) {
  const client = new QueryClient();
  const served = provider
    ? list.map((s) => (s.name === "LLM_PROVIDER" && !s.secret ? { ...s, value: provider } : s))
    : list;
  client.setQueryData(SETTINGS_QUERY_KEY, { settings: served });
  return renderToStaticMarkup(
    <QueryClientProvider client={client}>
      <DraftPanel id={id} />
    </QueryClientProvider>
  );
}

/** The <input> or <select> for one Setting, found by its id. */
function control(html: string, name: string): string {
  const match = html.match(new RegExp(`<(input|select)[^>]*id="setting-${name}"[^>]*>`));
  if (!match) throw new Error(`no control for ${name}`);
  return match[0];
}
const ids = (html: string) => [...html.matchAll(/id="setting-([A-Z_]+)"/g)].map((m) => m[1]);
const amberButtons = (html: string) => html.match(/<button[^>]*so-btn-primary/g) ?? [];

describe("DraftPanel", () => {
  describe("every item", () => {
    it.each(["llm-provider", "llm-advanced", "trading-switch", "finnhub", "shared-ai", "bargo", "license-key"])(
      "%s draws its fields as so-field labels, in a form with exactly one amber button, Save",
      (id) => {
        const html = render(id);
        expect(html).toContain("<form");
        expect(html).toContain('class="so-field"');
        expect(amberButtons(html)).toHaveLength(1);
        expect(html).toMatch(/<button type="submit"[^>]*so-btn-primary[^>]*disabled[^>]*>Save</);
        expect(html).toMatch(/<button type="button" class="so-btn"[^>]*disabled[^>]*>Discard</);
      }
    );
  });

  describe("the LLM Provider", () => {
    it("shows an env-set key as set by environment, with its last 4 characters, and won't edit it", () => {
      const html = render("llm-provider");
      expect(html).toContain("set by environment · ••••a1B2");
      expect(control(html, "ANTHROPIC_API_KEY")).toContain("disabled");
    });

    it("shows the chosen provider's key field and hides the others", () => {
      const html = render("llm-provider", { provider: "groq" });
      expect(ids(html)).toEqual(["LLM_PROVIDER", "GROQ_API_KEY", "LLM_MODEL"]);
      expect(html).toContain("saved · ••••WXYZ");
      expect(control(html, "GROQ_API_KEY")).not.toContain("disabled");
    });

    it("asks for a base URL, not a key, for self-hosted Ollama", () => {
      const html = render("llm-provider", { provider: "ollama" });
      expect(html).toContain('id="setting-OLLAMA_BASE_URL"');
      expect(html).not.toContain('id="setting-OLLAMA_API_KEY"');
    });

    it("offers every Active Provider choice, including none", () => {
      const select = render("llm-provider").match(/<select[^>]*id="setting-LLM_PROVIDER"[\s\S]*?<\/select>/)?.[0] ?? "";
      for (const id of ["anthropic", "ollama-cloud", "ollama", "groq", "none"]) expect(select).toContain(`value="${id}"`);
    });

    it("never puts a secret into an input's value, and offers a steel Clear for a stored one", () => {
      const html = render("llm-provider", { provider: "groq" });
      expect(control(html, "GROQ_API_KEY")).toContain('type="password"');
      expect(control(html, "GROQ_API_KEY")).toContain('value=""');
      expect(html).toMatch(/<button type="button" class="so-btn">Clear<\/button>/);
    });

    it("shows neither the Finnhub key nor an advanced Setting, which are items of their own", () => {
      for (const provider of ["anthropic", "ollama-cloud", "ollama", "groq", "none"]) {
        const html = render("llm-provider", { provider });
        expect(html).not.toContain("setting-FINNHUB_API_KEY");
        expect(html).not.toContain("setting-OLLAMA_VISION_MODEL");
      }
    });

    it("shows only the provider choice with AI off, and no Test connection", () => {
      const html = render("llm-provider", { provider: "none" });
      expect(ids(html)).toEqual(["LLM_PROVIDER"]);
      expect(html).not.toContain("Test connection");
    });

    it("has Test connection as a steel button in its foot, beside Save", () => {
      const html = render("llm-provider", { provider: "groq" });
      expect(html).toMatch(/<button type="button" class="so-btn">Test connection<\/button>/);
      expect(html).toContain("without saving them");
      expect(amberButtons(html)).toHaveLength(1);
    });

    it("shows no key field for OpenAI Codex, which signs in instead", () => {
      const html = render("llm-provider", { provider: "openai-codex" });
      expect(html).not.toMatch(/id="setting-(ANTHROPIC|OLLAMA|GROQ)_/);
      expect(ids(html)).toEqual(["LLM_PROVIDER", "LLM_MODEL"]);
    });
  });

  describe("the LLM Provider's advanced Settings", () => {
    it("holds the User's own LLM Provider's advanced Settings and none of the server's (#69)", () => {
      expect(ids(render("llm-advanced"))).toEqual([
        "FALLBACK_LLM_PROVIDER",
        "OLLAMA_MODEL",
        "OLLAMA_VISION_MODEL",
        "GROQ_VISION_MODEL",
        "ANTHROPIC_BASE_URL",
      ]);
    });

    it("shows a value from env as set by environment, and won't edit it", () => {
      const html = render("llm-advanced");
      expect(html).toContain("set by environment");
      expect(control(html, "OLLAMA_VISION_MODEL")).toContain("disabled");
      expect(control(html, "OLLAMA_VISION_MODEL")).toContain('value="llava-from-env"');
      expect(control(html, "GROQ_VISION_MODEL")).not.toContain("disabled");
    });

    it("offers each LLM Provider as the Fallback Provider, or none, but not 'AI off'", () => {
      const select = render("llm-advanced").match(/<select[^>]*id="setting-FALLBACK_LLM_PROVIDER"[\s\S]*?<\/select>/)?.[0] ?? "";
      for (const id of ["", "anthropic", "ollama-cloud", "ollama", "groq", "openai-codex"]) expect(select).toContain(`value="${id}"`);
      expect(select).not.toContain('value="none"');
    });
  });

  describe("the Trading Switch (#64)", () => {
    it("holds the Trading Switch alone", () => {
      expect(ids(render("trading-switch"))).toEqual(["TRADING_ENABLED"]);
    });

    it("shows one set by environment as such, and won't edit it", () => {
      const html = render("trading-switch", {
        list: settings.map((s) => (s.name === "TRADING_ENABLED" ? { ...s, source: "env" as const, editable: false } : s)),
      });
      expect(html).toContain("set by environment");
      expect(html).toMatch(/<select[^>]*id="setting-TRADING_ENABLED"[^>]*disabled/);
    });

    it("says there's nothing to set, with no Save, when the server reports no Trading Switch", () => {
      const html = render("trading-switch", { list: settings.filter((s) => s.name !== "TRADING_ENABLED") });
      expect(html).toContain("nothing to set here");
      expect(html).not.toContain(">Save<");
    });
  });

  describe("the server's Settings", () => {
    it("holds the Finnhub key alone", () => {
      expect(ids(render("finnhub"))).toEqual(["FINNHUB_API_KEY"]);
    });

    it("offers Shared AI off or on", () => {
      const select = render("shared-ai").match(/<select[^>]*id="setting-SHARED_AI"[\s\S]*?<\/select>/)?.[0] ?? "";
      expect(select).toContain('value="false"');
      expect(select).toContain('value="true"');
    });

    it("shows the Bargo key write-only, by label, and one from env as set by environment", () => {
      const html = render("bargo");
      expect(html).toContain("Bargo API key");
      expect(control(html, "BARGO_API_KEY")).toContain('type="password"');
      expect(control(html, "BARGO_API_KEY")).not.toContain('value="Q7zX');
      expect(html).toContain("••••Q7zX");
      const fromEnv = settings.map((s) => (s.name === "BARGO_API_KEY" ? { ...s, source: "env" as const, editable: false } : s));
      const envHtml = render("bargo", { list: fromEnv });
      expect(control(envHtml, "BARGO_API_KEY")).toContain("disabled");
      expect(envHtml).toContain("set by environment · ••••Q7zX");
      expect(envHtml).not.toContain(">Clear<");
    });
  });

  // Moved from the Plugins page's License Key pane (ADR-0010, eodgooch/OpenTerminal#179, #86).
  describe("the License Key", () => {
    const licenseKey = (source: SettingView["source"]): SettingView => ({
      name: "ELDORADO_LICENSE_KEY",
      tier: "plugins",
      source,
      editable: source !== "env",
      secret: true,
      set: source !== "default",
      last4: source === "default" ? null : "K9pQ",
    });
    const withKey = (source: SettingView["source"]) =>
      render("license-key", { list: settings.map((s) => (s.name === "ELDORADO_LICENSE_KEY" ? licenseKey(source) : s)) });

    it("shows the License Key alone, as a write-only field with a steel Clear, and one amber Save", () => {
      const html = withKey("stored");
      expect(ids(html)).toEqual(["ELDORADO_LICENSE_KEY"]);
      expect(control(html, "ELDORADO_LICENSE_KEY")).toContain('type="password"');
      expect(control(html, "ELDORADO_LICENSE_KEY")).not.toContain("disabled");
      expect(control(html, "ELDORADO_LICENSE_KEY")).not.toMatch(/value="[^"]/);
      expect(html).toContain("saved · ••••K9pQ");
      expect(html).toMatch(/<button type="button" class="so-btn">Clear<\/button>/);
      expect(amberButtons(html)).toHaveLength(1);
    });

    it("says it's one key for every paid plugin", () => {
      expect(withKey("stored")).toContain("One key for every paid plugin on your account");
    });

    it("shows a License Key set by environment as such, and won't let it be edited", () => {
      const html = withKey("env");
      expect(html).toContain("set by environment · ••••K9pQ");
      expect(control(html, "ELDORADO_LICENSE_KEY")).toContain("disabled");
      expect(html).not.toContain(">Clear<");
    });
  });
});
