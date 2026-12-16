import { describe, expect, it } from "vitest";
import { renderToStaticMarkup } from "react-dom/server";
import PluginPane from "./PluginPane";
import type { PluginSettingEdit, PluginSettingView, PluginView } from "../../lib/pluginSettings";

// One Plugin's panel (#86; the Plugins page, eodgooch/OpenTerminal#252, until then; formerly
// Settings › Plugins, ADR-0010, eodgooch/OpenTerminal#176), server-rendered to static markup like
// the other component tests here. Its behavior against the API is in SettingsPanels.test.tsx.

const plugin = (id: string, enabled: boolean, source: PluginView["source"] = "default"): PluginView => ({
  id,
  name: `@acme/plugin-${id}`,
  description: "",
  enabled,
  source,
  editable: source !== "env",
  settings: [],
  needsSetup: false,
});

const render = (
  p: PluginView,
  state: { settingsDraft?: Record<string, PluginSettingEdit>; checking?: boolean; switchDraft?: boolean } & Partial<{
    dirty: boolean;
    saved: boolean;
    saveError: Error | null;
  }> = {}
) =>
  renderToStaticMarkup(
    <PluginPane
      plugin={p}
      settingsDraft={state.settingsDraft ?? {}}
      onSettingChange={() => {}}
      switchDraft={state.switchDraft}
      onSwitch={() => {}}
      onCheck={() => {}}
      checking={state.checking}
      dirty={state.dirty ?? false}
      saving={false}
      saved={state.saved ?? false}
      saveError={state.saveError ?? null}
      onSave={() => {}}
      onDiscard={() => {}}
    />
  );

const base = { description: "", source: "default" as const, editable: true, required: false, missing: false };
const TOPIC: PluginSettingView = {
  ...base,
  key: "topic",
  label: "Proverb topic",
  description: "What the proverbs are about.",
  type: "select",
  options: [{ value: "any", label: "Any topic" }, { value: "risk", label: "Risk" }],
  value: "any",
};
const TOKEN: PluginSettingView = { ...base, key: "token", label: "Service token", type: "secret", set: true, last4: "9876", source: "stored" };
const LOUD: PluginSettingView = { ...base, key: "loud", label: "Shout it", type: "boolean", value: true };
const NAME: PluginSettingView = { ...base, key: "name", label: "Your name", type: "text", value: "Ada", source: "env", editable: false };

function input(html: string, id: string): string {
  const match = html.match(new RegExp(`<input[^>]*id="${id.replace(/\./g, "\\.")}"[^>]*>`));
  if (!match) throw new Error(`no input ${id}`);
  return match[0];
}
const toggle = (html: string, id: string) => input(html, `plugin-${id}-enabled`);

describe("PluginPane", () => {
  it("heads the panel with its on/off switch, showing whether it's on", () => {
    expect(toggle(render(plugin("example", true)), "example")).toContain("checked");
    expect(toggle(render(plugin("off", false, "stored")), "off")).not.toContain("checked");
    expect(render(plugin("off", false, "stored"))).toContain("saved");
  });

  // #90: the switch is a drafted field, saved with the panel's one Save.
  it("shows the switch's unsaved choice, and a Save, the panel's one amber button, for it", () => {
    const html = render(plugin("example", true), { switchDraft: false, dirty: true });
    expect(toggle(html, "example")).not.toContain("checked");
    expect(html).toMatch(/<form aria-label="plugin-example settings"/);
    expect(html).toMatch(/<button type="submit" class="so-btn so-btn-primary">Save<\/button>/);
    expect(html.match(/so-btn-primary/g)).toHaveLength(1);
    expect(toggle(render(plugin("off", false), { switchDraft: true, dirty: true }), "off")).toContain("checked");
  });

  it("shows one switched by environment as such, and won't let it be switched", () => {
    const html = render(plugin("example", true, "env"));
    expect(toggle(html, "example")).toContain("disabled");
    expect(html).toContain("set by environment");
  });

  it("says when switching reaches the workspace", () => {
    expect(render(plugin("example", true))).toMatch(/widgets when you go back to the workspace/);
  });

  it("draws the Plugin's declared Settings (eodgooch/OpenTerminal#177) in the board look, with the panel's one amber Save", () => {
    const html = render({ ...plugin("example", true), settings: [TOPIC, TOKEN, LOUD] });
    expect(html).toContain("Proverb topic");
    expect(html).toMatch(/<select[^>]*id="setting-plugin\.example\.topic"/);
    expect(html).toContain("Any topic");
    expect(input(html, "setting-plugin.example.token")).toContain('type="password"');
    expect(html).toContain("saved · ••••9876");
    expect(input(html, "setting-plugin.example.loud")).toContain("checked");
    expect(html).toContain("Shout it");
    expect(html).toMatch(/<form aria-label="plugin-example settings"/);
    expect(html).toMatch(/<button type="submit"[^>]*disabled=""[^>]*>Save<\/button>/);
    expect(html).toContain('class="so-field"');
    expect(html.match(/so-btn-primary/g)).toHaveLength(1);
  });

  it("starts with the Plugin's package description as its intro", () => {
    const html = render({ ...plugin("example", true), description: "Example El Dorado plugin: a route, a tool and a widget." });
    expect(html).toMatch(/<p class="so-intro">Example El Dorado plugin: a route, a tool and a widget\.<\/p>/);
    expect(html.indexOf("data-plugin-head")).toBeLessThan(html.indexOf("Example El Dorado plugin"));
    expect(html.indexOf("Example El Dorado plugin")).toBeLessThan(html.indexOf("Switching it on or off"));
  });

  it("shows no intro for a Plugin without a description", () => {
    expect(render(plugin("example", true))).not.toMatch(/<p[^>]*><\/p>/);
  });

  it("puts a Setting's description behind an ⓘ beside it, not as dim text under it", () => {
    const html = render({ ...plugin("example", true), settings: [TOPIC] });
    expect(html).toMatch(/<button[^>]*aria-label="About Proverb topic"[^>]*>ⓘ<\/button>/);
    expect(html).toMatch(/<span[^>]*id="setting-plugin\.example\.topic-help"[^>]*hidden=""[^>]*>What the proverbs are about\.<\/span>/);
    expect(html).not.toContain('<span class="dim">What the proverbs are about.</span>');
  });

  it("announces the description as the field's own, for a select, a secret, a text and a boolean", () => {
    const described = (s: PluginSettingView) => ({ ...s, description: `About ${s.key}.` });
    const html = render({ ...plugin("example", true), settings: [TOPIC, described(TOKEN), described(LOUD), described(NAME)] });
    expect(html).toMatch(/<select[^>]*id="setting-plugin\.example\.topic"[^>]*aria-describedby="setting-plugin\.example\.topic-help"/);
    for (const key of ["token", "loud", "name"]) {
      expect(input(html, `setting-plugin.example.${key}`)).toContain(`aria-describedby="setting-plugin.example.${key}-help"`);
      expect(html).toContain(`id="setting-plugin.example.${key}-help"`);
      expect(html).toContain(`About ${key}.`);
    }
  });

  it("keeps a field's short state inline beside its label", () => {
    const html = render({ ...plugin("example", true), settings: [{ ...TOKEN, description: "The token." }, { ...NAME, description: "Your name." }] });
    expect(html).toContain("saved · ••••9876");
    expect(html).toContain("set by environment");
  });

  it("has no ⓘ for a Setting with no description", () => {
    const html = render({ ...plugin("example", true), settings: [TOKEN, LOUD, NAME] });
    expect(html).not.toContain("ⓘ");
    expect(html).not.toContain("aria-describedby");
  });

  it("offers a Save for a Plugin without Settings, for its switch, but none when the switch is set by environment", () => {
    expect(render(plugin("example", true))).toContain(">Save<");
    expect(render(plugin("example", true, "env"))).not.toContain(">Save<");
  });

  it("keeps one amber button with a Check, a Setting and a switch to save", () => {
    const html = render({ ...plugin("example", true), settings: [TOPIC], connection: { state: "not-checked" } }, { dirty: true });
    expect(html.match(/so-btn-primary/g)).toHaveLength(1);
    expect(html).toMatch(/<button type="button" class="so-btn">Check<\/button>/);
  });

  it("shows a Setting set by environment as such, and won't let it be edited", () => {
    const html = render({ ...plugin("example", true), settings: [NAME] });
    expect(input(html, "setting-plugin.example.name")).toContain("disabled");
    expect(html).toContain("set by environment");
    expect(html).toContain("Ada");
  });

  it("shows unsaved Setting edits from the draft, never a secret's saved value, and enables Save", () => {
    const html = render(
      { ...plugin("example", true), settings: [TOPIC, TOKEN, LOUD] },
      { settingsDraft: { topic: "risk", loud: false }, dirty: true }
    );
    expect(html).toMatch(/<option value="risk" selected/);
    expect(input(html, "setting-plugin.example.loud")).not.toContain("checked");
    expect(html).not.toMatch(/value="[^"]*9876/);
    expect(html).toMatch(/<button type="submit"[^>]*>Save<\/button>/);
    expect(html).not.toMatch(/<button type="submit"[^>]*disabled/);
  });

  it("confirms a saved Plugin Setting the way every panel does (eodgooch/OpenTerminal#244, #85)", () => {
    const html = render({ ...plugin("example", true), settings: [TOPIC] }, { saved: true });
    expect(html).toContain("✓ Saved");
    expect(render({ ...plugin("example", true), settings: [TOPIC] }, { saved: true, dirty: true })).not.toContain("✓ Saved");
  });

  it("shows a failed Save, of the switch or a Setting, or a failed Check in place", () => {
    const html = renderToStaticMarkup(
      <PluginPane
        plugin={plugin("example", true)}
        settingsDraft={{}}
        onSettingChange={() => {}}
        switchDraft={false}
        onSwitch={() => {}}
        onCheck={() => {}}
        checkError={new Error("timed out")}
        dirty
        saving={false}
        saved={false}
        saveError={new Error("refused")}
        onSave={() => {}}
        onDiscard={() => {}}
      />
    );
    expect(html).toMatch(/<p class="so-error" role="alert">refused<\/p>/);
    expect(html).toMatch(/<p class="so-error" role="alert">Couldn(&#x27;|')t check: timed out<\/p>/);
  });
});

describe("PluginPane: a paid plugin's status (eodgooch/OpenTerminal#180)", () => {
  const paid = (status: NonNullable<PluginView["status"]>): PluginView => ({ ...plugin("paid", true), status });

  it("shows what the hosted API last said, in words", () => {
    expect(render(paid("active"))).toMatch(/Status:.*active/);
    expect(render(paid("not-included"))).toContain("not included in your license");
    expect(render(paid("unreachable"))).toContain("unreachable");
    expect(render(paid("not-checked"))).toContain("not checked yet");
    expect(render(paid("missing-key"))).toContain("no License Key set");
  });

  it("offers a steel Check button that doesn't submit a form", () => {
    expect(render(paid("not-checked"))).toMatch(/<button type="button" class="so-btn">Check<\/button>/);
  });

  it("shows a refused or failed status in red, as its row's lamp", () => {
    expect(render(paid("not-included"))).toContain('data-plugin-status="failed"');
    expect(render(paid("not-included"))).toMatch(/data-dot="failed"><span class="so-lamp" data-lamp="failing"/);
    expect(render(paid("active"))).not.toContain('data-plugin-status="failed"');
  });

  it("puts Check in the foot beside Save for a Plugin with Settings", () => {
    const html = render({ ...paid("active"), settings: [TOPIC] });
    expect(html.indexOf(">Check<")).toBeGreaterThan(html.indexOf(">Save<"));
  });

  it("shows the Check under way, and disables it, while it runs", () => {
    expect(render(paid("not-checked"), { checking: true })).toMatch(
      /<button type="button"[^>]*disabled=""[^>]*>Checking…<\/button>/
    );
  });

  it("shows no status row for a plugin without a statusPath", () => {
    const html = render(plugin("free", true));
    expect(html).not.toContain("Status:");
    expect(html).not.toContain("Check");
  });
});

describe("PluginPane: a plugin's connection check (eodgooch/OpenTerminal#204)", () => {
  const broker = (connection: NonNullable<PluginView["connection"]>): PluginView => ({ ...plugin("broker", false), connection });
  const AT = "2026-12-05T18:30:00.000Z";

  it("says it hasn't been checked yet, with a Check button", () => {
    const html = render(broker({ state: "not-checked" }));
    expect(html).toMatch(/Connection:.*not checked yet/);
    expect(html).toMatch(/<button type="button"[^>]*>Check<\/button>/);
  });

  it("shows the check's own words, whether it connected or not", () => {
    const ok = render(broker({ state: "ok", message: "Production: connected, 2 accounts.", checkedAt: AT }));
    expect(ok).toMatch(/Connection:.*connected/);
    expect(ok).toContain("Production: connected, 2 accounts.");
    const failed = render(
      broker({ state: "failed", message: "tastytrade rejected the client secret or refresh token.", checkedAt: AT })
    );
    expect(failed).toMatch(/Connection:.*failed/);
    expect(failed).toContain("tastytrade rejected the client secret or refresh token.");
  });

  it("shows no connection row for a plugin without a check", () => {
    expect(render(plugin("free", true))).not.toContain("Connection:");
  });
});

// A Trade Grant and a per-user Setting are each User's own, given and saved in the Plugin's
// Broker row (ADR-0021, #65), so its Plugin panel, an Admin's, offers neither.
describe("PluginPane: what each User sets in their Broker row (#65)", () => {
  const bot = (tradeGrant: boolean): PluginView => ({ ...plugin("bot", true), tradeGrant });
  const HOST: PluginSettingView = { ...base, key: "host", label: "Host", type: "text", value: "https://broker.test", perUser: false };
  const TOKEN: PluginSettingView = { ...base, key: "token", label: "Your token", type: "secret", set: true, last4: "1111", perUser: true };

  it("offers no Trade Grant, and points to the Plugin's Broker row for it", () => {
    const html = render(bot(false));
    expect(html).not.toContain("plugin-bot-trade-grant");
    expect(toggle(html, "bot")).toContain("checked");
    expect(html).toMatch(/Each User gives it their own Trade Grant in/);
    expect(html).toContain('href="/settings/brokers/bot"');
  });

  it("draws only the server Settings, and says each User signs in with their own credentials", () => {
    const html = render({ ...plugin("broker", true), settings: [HOST, TOKEN] });
    expect(html).toContain("Host");
    expect(html).not.toContain("Your token");
    expect(html).toMatch(/Each User signs in with their own credentials in/);
  });

  it("says nothing of a Broker row for a plugin with neither", () => {
    expect(render({ ...plugin("example", true), settings: [HOST] })).not.toContain("/settings/brokers");
  });
});

describe("PluginPane's required Settings and needs setup (#40)", () => {
  const MISSING: PluginSettingView = { ...base, key: "token", label: "Service token", type: "secret", set: false, last4: null, required: true, missing: true };
  const SET: PluginSettingView = { ...TOPIC, required: true };
  const tagOf = (html: string, label: string) => {
    const at = html.indexOf(`>${label}</label>`);
    expect(at).toBeGreaterThan(-1);
    return html.slice(at, html.indexOf("</span>", html.indexOf("data-required", at)) + 7);
  };

  it("shows needs setup as the panel's state, and keeps Check enabled", () => {
    const html = render({ ...plugin("a", true), needsSetup: true, settings: [MISSING], connection: { state: "not-checked" } });
    expect(html).toContain('data-dot="needs-setup"');
    expect(html).toMatch(/<button type="button" class="so-btn">Check<\/button>/);
  });

  it("tags a currently required Setting, in the needs-setup colour while the Plugin is on and it is missing", () => {
    const html = render({ ...plugin("a", true), needsSetup: true, settings: [MISSING, SET, LOUD] });
    expect(tagOf(html, "Service token")).toContain('data-required="needs-setup"');
    expect(tagOf(html, "Service token")).toContain("needs-setup");
    expect(tagOf(html, "Proverb topic")).toContain('data-required="dim"');
    expect(tagOf(html, "Proverb topic")).not.toContain("needs-setup");
    expect(html.match(/data-required=/g)).toHaveLength(2);
  });

  it("tags a required boolean beside its label too", () => {
    const html = render({ ...plugin("a", true), settings: [{ ...LOUD, required: true }] });
    expect(html).toContain('data-required="dim"');
  });

  it("keeps the tag dim while the Plugin is off", () => {
    const html = render({ ...plugin("a", false), settings: [MISSING] });
    expect(html).toContain('data-required="dim"');
    expect(html).not.toContain("needs-setup");
  });
});

describe("PluginPane's docs links (Plugin API 2.4.0, #41)", () => {
  const links = (html: string) => html.match(/<a [^>]*>[^<]*<\/a>/g) ?? [];
  // The head: its on/off switch, its state and its links.
  const headOf = (html: string) => {
    const at = html.indexOf("data-plugin-head");
    return html.slice(at, html.indexOf("</div>", at));
  };

  it("links the Plugin's https: homepage as Docs ↗ at the panel's head, in a new tab", () => {
    const html = render({ ...plugin("a", true), homepage: "https://example.com/docs" });
    const [docs] = links(headOf(html));
    expect(docs).toContain('href="https://example.com/docs"');
    expect(docs).toContain('target="_blank"');
    expect(docs).toContain('rel="noopener noreferrer"');
    expect(docs).toContain("Docs ↗");
  });

  it("shows no Docs link for a Plugin without a homepage", () => {
    expect(render(plugin("a", true))).not.toContain("Docs ↗");
  });

  it("ends a Setting's ⓘ popover with Learn more ↗ for its helpUrl, for a field and a boolean alike", () => {
    const html = render({
      ...plugin("a", true),
      settings: [
        { ...TOKEN, description: "From your account.", helpUrl: "https://example.com/tokens" },
        { ...LOUD, helpUrl: "https://example.com/loud" },
      ],
    });
    const learnMore = links(html).filter((a) => a.includes("Learn more ↗"));
    expect(learnMore).toHaveLength(2);
    expect(learnMore[0]).toContain('href="https://example.com/tokens"');
    expect(learnMore[1]).toContain('href="https://example.com/loud"');
    for (const a of learnMore) expect(a).toContain('rel="noopener noreferrer"');
    expect(html).toContain('aria-label="About Shout it"');
  });

  it("has no Learn more for a Setting without a helpUrl", () => {
    expect(render({ ...plugin("a", true), settings: [TOPIC] })).not.toContain("Learn more");
  });
});

describe("PluginPane's setup guide (Plugin API 2.4.0, #42)", () => {
  const STEPS: PluginView["setupSteps"] = [
    { text: "Make an account.", url: "https://example.com/sign-up", kind: "info", done: false },
    { text: "Paste your token.", kind: "settings", done: true },
    { text: "Press Check.", kind: "connected", done: false },
  ];

  it("shows the steps at the top of the pane, under its header and before its description, on or off", () => {
    for (const enabled of [true, false]) {
      const html = render({ ...plugin("a", enabled), description: "Does things.", setupSteps: STEPS });
      const guide = html.indexOf('data-setup-guide="steps"');
      expect(guide).toBeGreaterThan(html.indexOf('id="plugin-a-enabled"'));
      expect(guide).toBeLessThan(html.indexOf("Does things."));
      expect(html).toContain("3. Press Check.");
    }
  });

  it("collapses the guide once every step that can tick has", () => {
    const html = render({ ...plugin("a", true), setupSteps: STEPS.map((s) => ({ ...s, done: s.kind !== "info" })) });
    expect(html).toContain('data-setup-guide="complete"');
    expect(html).not.toContain("Press Check.");
  });

  it("shows no guide for a Plugin without steps", () => {
    expect(render(plugin("a", true))).not.toContain("data-setup-guide");
  });
});
