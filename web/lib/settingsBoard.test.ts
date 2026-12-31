import { FIXED_SETTINGS_ITEMS, settingsCatalogue } from "@crimsoncowlabs/el-dorado-settings-catalogue";
import { describe, expect, it } from "vitest";
import { cataloguePlugin, type PluginView } from "./pluginSettings";
import type { SettingView } from "./settingsForm";
import {
  BOARD_FIXED_ITEMS,
  filterSettingsBoard,
  PERSONAL_ITEMS,
  SERVER_ITEMS,
  settingsBoard,
  settingsItemGroup,
  settingsItemHref,
  settingsItemOf,
  type SettingsBoardInput,
  type SettingsBoardRow,
} from "./settingsBoard";

// The Settings board's URLs (#81, #83): each item at /settings/<item>, Plugins kept at
// /settings/plugins/[id], and today's section URLs sent to their first item.

describe("settingsItemHref", () => {
  it("puts an item at /settings/<item>", () => {
    expect(settingsItemHref("llm-provider")).toBe("/settings/llm-provider");
    expect(settingsItemHref("api-tokens")).toBe("/settings/api-tokens");
    expect(settingsItemHref("license-key")).toBe("/settings/license-key");
  });

  it("keeps a Plugin at /settings/plugins/[id] and a Broker Plugin under /settings/brokers, its id encoded", () => {
    expect(settingsItemHref("plugins/tastytrade")).toBe("/settings/plugins/tastytrade");
    expect(settingsItemHref("plugins/@acme/x")).toBe("/settings/plugins/%40acme%2Fx");
    expect(settingsItemHref("brokers/tastytrade")).toBe("/settings/brokers/tastytrade");
  });
});

describe("settingsItemGroup", () => {
  it("puts Plugins and the server's items in Server, and the rest in Personal", () => {
    expect(settingsItemGroup("plugins/tastytrade")).toBe("server");
    expect(settingsItemGroup("users")).toBe("server");
    expect(settingsItemGroup("brokers/tastytrade")).toBe("personal");
    expect(settingsItemGroup("passkeys")).toBe("personal");
  });
});

describe("settingsItemOf", () => {
  it("opens the item a URL names, with no redirect", () => {
    expect(settingsItemOf("/settings/passkeys")).toEqual({ id: "passkeys" });
    expect(settingsItemOf("/settings/shared-ai/")).toEqual({ id: "shared-ai" });
    expect(settingsItemOf("/settings/users")).toEqual({ id: "users" });
  });

  it("opens the first item at /settings", () => {
    expect(settingsItemOf("/settings")).toEqual({ id: "llm-provider" });
    expect(settingsItemOf("/settings/")).toEqual({ id: "llm-provider" });
  });

  it("sends each of today's section URLs to its first item", () => {
    expect(settingsItemOf("/settings/ai")).toEqual({ id: "llm-provider", redirect: "/settings/llm-provider" });
    expect(settingsItemOf("/settings/profile")).toEqual({ id: "passkeys", redirect: "/settings/passkeys" });
    expect(settingsItemOf("/settings/brokers")).toEqual({ id: "trading-switch", redirect: "/settings/trading-switch" });
    expect(settingsItemOf("/settings/market-data")).toEqual({ id: "finnhub", redirect: "/settings/finnhub" });
    expect(settingsItemOf("/settings/advanced")).toEqual({ id: "shared-ai", redirect: "/settings/shared-ai" });
  });

  it("sends /settings/plugins to the first Plugin, or the License Key with none installed", () => {
    expect(settingsItemOf("/settings/plugins", ["llm-provider", "plugins/alpha", "plugins/beta"])).toEqual({
      id: "plugins/alpha",
      redirect: "/settings/plugins/alpha",
    });
    expect(settingsItemOf("/settings/plugins", ["llm-provider", "license-key"])).toEqual({
      id: "license-key",
      redirect: "/settings/license-key",
    });
    expect(settingsItemOf("/settings/plugins")).toEqual({ id: "license-key", redirect: "/settings/license-key" });
  });

  it("keeps every Plugin URL, decoding its id", () => {
    expect(settingsItemOf("/settings/plugins/tastytrade")).toEqual({ id: "plugins/tastytrade" });
    expect(settingsItemOf("/settings/plugins/%40acme%2Fx")).toEqual({ id: "plugins/@acme/x" });
    expect(settingsItemOf("/settings/brokers/tastytrade")).toEqual({ id: "brokers/tastytrade" });
  });

  it("sends the Plugins page's General items to their own items", () => {
    expect(settingsItemOf("/settings/plugins/license-key")).toEqual({ id: "license-key", redirect: "/settings/license-key" });
    expect(settingsItemOf("/settings/plugins/market-data")).toEqual({
      id: "market-data-order",
      redirect: "/settings/market-data-order",
    });
  });

  it("names no item for anything else", () => {
    expect(settingsItemOf("/settings/nope")).toBeUndefined();
    expect(settingsItemOf("/settings/passkeys/extra")).toBeUndefined();
    expect(settingsItemOf("/")).toBeUndefined();
    expect(settingsItemOf("/settingsx")).toBeUndefined();
  });
});

// The board's rows: each item's value, Setting Source and lamp.

const plain = (name: string, value: string | null, source: SettingView["source"] = "stored"): SettingView => ({
  name,
  tier: "setup",
  source,
  editable: source !== "env",
  secret: false,
  value,
});
const secret = (name: string, set: boolean, source: SettingView["source"] = "stored"): SettingView => ({
  name,
  tier: "setup",
  source: set ? source : "default",
  editable: source !== "env",
  secret: true,
  set,
  last4: set ? "1234" : null,
});

const plugin = (id: string, over: Partial<PluginView> = {}): PluginView => ({
  id,
  name: `@acme/plugin-${id}`,
  description: "",
  enabled: true,
  source: "stored",
  editable: true,
  settings: [],
  needsSetup: false,
  ...over,
});

const brokerPlugin = (id: string, over: Partial<PluginView> = {}): PluginView =>
  plugin(id, {
    tradeGrant: false,
    settings: [
      {
        key: "username",
        label: "Username",
        description: "",
        source: "stored",
        editable: true,
        required: true,
        missing: false,
        perUser: true,
        type: "text",
        value: "me",
      },
    ],
    ...over,
  });

const anthropic = (over: { key?: SettingView; model?: string } = {}): SettingView[] => [
  plain("LLM_PROVIDER", "anthropic"),
  over.key ?? secret("ANTHROPIC_API_KEY", true),
  plain("LLM_MODEL", over.model ?? "claude-sonnet"),
];

function row(input: Partial<SettingsBoardInput>, id: string): SettingsBoardRow {
  const found = settingsBoard({ admin: true, ...input })
    .flatMap((g) => g.rows)
    .find((r) => r.id === id);
  if (!found) throw new Error(`no row ${id}`);
  return found;
}

const shown = (r: SettingsBoardRow) => ({ value: r.value, source: r.source, lamp: r.lamp });

describe("settingsBoard: groups and Admin gating", () => {
  it("gives an Admin the Personal rows, then the Server rows, each in order with its Plugins", () => {
    const groups = settingsBoard({ admin: true, plugins: [brokerPlugin("tasty"), plugin("news")] });
    expect(groups.map((g) => g.label)).toEqual(["Personal", "Server"]);
    expect(groups[0].rows.map((r) => r.id)).toEqual([
      "llm-provider",
      "llm-advanced",
      "trading-switch",
      "brokers/tasty",
      "alert-delivery",
      "passkeys",
      "password",
      "sessions",
      "api-tokens",
    ]);
    expect(groups[1].rows.map((r) => r.id)).toEqual([
      "finnhub",
      "market-data-order",
      "plugins/tasty",
      "plugins/news",
      "license-key",
      "sign-up",
      "users",
      "shared-ai",
      "bargo",
    ]);
    expect(groups[0].rows.every((r) => r.group === "personal")).toBe(true);
    expect(groups[1].rows.every((r) => r.group === "server")).toBe(true);
    expect(groups[0].rows[3]).toMatchObject({ label: "plugin-tasty", href: "/settings/brokers/tasty" });
    expect(groups[1].rows[2]).toMatchObject({ label: "plugin-tasty Plugin", href: "/settings/plugins/tasty" });
    expect(groups[1].rows[3]).toMatchObject({ label: "plugin-news", href: "/settings/plugins/news" });
  });

  it("gives anyone else only the Personal rows, as it does while it isn't known whether they're an Admin", () => {
    for (const admin of [false, undefined]) {
      const groups = settingsBoard({ admin, plugins: [brokerPlugin("tasty")] });
      expect(groups.map((g) => g.id)).toEqual(["personal"]);
      expect(groups[0].rows.map((r) => r.id)).toContain("brokers/tasty");
    }
  });

  it("lists a Broker Plugin under Personal only while it is on and has something of the User's", () => {
    const ids = (plugins: PluginView[]) =>
      settingsBoard({ admin: false, plugins })[0]
        .rows.map((r) => r.id)
        .filter((id) => id.startsWith("brokers/"));
    expect(ids([brokerPlugin("tasty", { enabled: false })])).toEqual([]);
    expect(ids([plugin("news")])).toEqual([]);
    expect(ids([plugin("grant-only", { tradeGrant: true })])).toEqual(["brokers/grant-only"]);
  });

  it("lists every row's URL so settingsItemOf finds it again", () => {
    const board = settingsBoard({ admin: true, plugins: [brokerPlugin("@acme/tasty")] });
    for (const r of board.flatMap((g) => g.rows)) expect(settingsItemOf(r.href)).toEqual({ id: r.id });
  });
});

describe("settingsBoard: the LLM Provider", () => {
  it("shows the LLM Provider and model, lit, when its key is set", () => {
    expect(shown(row({ settings: anthropic() }, "llm-provider"))).toEqual({
      value: "Anthropic · claude-sonnet",
      source: "own",
      lamp: "lit",
    });
  });

  it("is unlit with no key, and with the AI off", () => {
    expect(shown(row({ settings: anthropic({ key: secret("ANTHROPIC_API_KEY", false) }) }, "llm-provider"))).toEqual({
      value: "Anthropic · no key",
      source: "own",
      lamp: "unlit",
    });
    expect(shown(row({ settings: [plain("LLM_PROVIDER", "none")] }, "llm-provider"))).toEqual({
      value: "AI off",
      source: "own",
      lamp: "unlit",
    });
  });

  it("shows the server's through Shared AI while the User has none of their own", () => {
    const ai = { available: true, source: "shared" as const, sharedAi: true, ownIsServers: false };
    expect(shown(row({ settings: [plain("LLM_PROVIDER", "none")], ai }, "llm-provider"))).toEqual({
      value: "Server's, through Shared AI",
      source: "server",
      lamp: "lit",
    });
  });

  // #92: the Source follows where the value comes from, as the panel says it.
  it("is the server's when the User's own LLM Provider is the server's, else the User's own", () => {
    const servers = { available: true, source: "own" as const, sharedAi: false, ownIsServers: true };
    expect(shown(row({ settings: anthropic(), ai: servers }, "llm-provider"))).toEqual({
      value: "Anthropic · claude-sonnet",
      source: "server",
      lamp: "lit",
    });
    const noKey = anthropic({ key: secret("ANTHROPIC_API_KEY", false) });
    const unset = { ...servers, available: false, source: null };
    expect(shown(row({ settings: noKey, ai: unset }, "llm-provider"))).toEqual({
      value: "Anthropic · no key",
      source: "server",
      lamp: "unlit",
    });
    const own = { ...servers, ownIsServers: false };
    expect(row({ settings: anthropic(), ai: own }, "llm-provider").source).toBe("own");
  });

  it("takes a base URL or a ChatGPT sign-in as its connection", () => {
    const ollama = [plain("LLM_PROVIDER", "ollama"), plain("OLLAMA_BASE_URL", null), plain("LLM_MODEL", "")];
    expect(row({ settings: ollama }, "llm-provider").value).toBe("Ollama · no base URL");
    const codex = [plain("LLM_PROVIDER", "openai-codex"), plain("LLM_MODEL", "gpt-5")];
    expect(shown(row({ settings: codex, providerSignIn: { state: "not-signed-in" } }, "llm-provider"))).toMatchObject({
      value: "OpenAI Codex · not signed in",
      lamp: "unlit",
    });
    const signedIn = { state: "signed-in" as const, email: "a@b.c", plan: "plus" };
    expect(shown(row({ settings: codex, providerSignIn: signedIn }, "llm-provider"))).toMatchObject({
      value: "OpenAI Codex · gpt-5",
      lamp: "lit",
    });
    const expired = { state: "expired" as const, email: null, plan: null };
    expect(row({ settings: codex, providerSignIn: expired }, "llm-provider").lamp).toBe("failing");
  });

  it("is locked when set by environment", () => {
    const env = [
      plain("LLM_PROVIDER", "anthropic", "env"),
      secret("ANTHROPIC_API_KEY", true, "env"),
      plain("LLM_MODEL", "claude-sonnet", "env"),
    ];
    expect(shown(row({ settings: env }, "llm-provider"))).toEqual({
      value: "Anthropic · claude-sonnet",
      source: "env",
      lamp: "locked",
    });
  });

  it("is failing after a failed Test connection, and checking while one runs", () => {
    const failed = { ok: false as const, reason: "bad-key" as const, message: "Bad key" };
    expect(row({ settings: anthropic(), llmCheck: failed }, "llm-provider").lamp).toBe("failing");
    const passed = { ok: true as const, model: "m", message: "ok" };
    expect(row({ settings: anthropic(), llmCheck: passed }, "llm-provider").lamp).toBe("lit");
    expect(row({ settings: anthropic(), checking: ["llm-provider"] }, "llm-provider").lamp).toBe("checking");
  });

  it("shows the on-load check's failure red, with its reason, and checking while it runs (#88)", () => {
    const failed = (reason: "bad-key" | "unreachable" | "unknown-model") => ({
      provider: { state: "failed" as const, reason, message: "m", checkedAt: "2026-12-01T00:00:00Z" },
      fallback: { state: "none" as const },
    });
    expect(shown(row({ settings: anthropic(), llmOnLoad: failed("bad-key") }, "llm-provider"))).toEqual({
      value: "Anthropic · key refused",
      source: "own",
      lamp: "failing",
    });
    expect(row({ settings: anthropic(), llmOnLoad: failed("unreachable") }, "llm-provider").value).toBe("Anthropic · unreachable");
    expect(row({ settings: anthropic(), llmOnLoad: failed("unknown-model") }, "llm-provider").value).toBe("Anthropic · unknown model");
    expect(row({ settings: anthropic(), llmOnLoadChecking: true }, "llm-provider").lamp).toBe("checking");
    const ok = { provider: { state: "ok" as const, message: "m", checkedAt: "2026-12-01T00:00:00Z" }, fallback: { state: "none" as const } };
    expect(row({ settings: anthropic(), llmOnLoad: ok }, "llm-provider").lamp).toBe("lit");
    // A row with nothing to check never shows it checking.
    expect(row({ settings: anthropic({ key: secret("ANTHROPIC_API_KEY", false) }), llmOnLoadChecking: true }, "llm-provider").lamp).toBe(
      "unlit"
    );
  });

  it("lets a Test connection run since the page loaded win over the on-load check, and names its reason", () => {
    const onLoad = {
      provider: { state: "failed" as const, reason: "bad-key" as const, message: "m", checkedAt: "2026-12-01T00:00:00Z" },
      fallback: { state: "none" as const },
    };
    const passed = { ok: true as const, model: "m", message: "ok" };
    expect(row({ settings: anthropic(), llmOnLoad: onLoad, llmCheck: passed }, "llm-provider").lamp).toBe("lit");
    const down = { ok: false as const, reason: "provider-error" as const, message: "down" };
    expect(row({ settings: anthropic(), llmCheck: down }, "llm-provider").value).toBe("Anthropic · provider error");
  });

  it("reads not checked yet for ollama-cloud, never checked on load, until Test connection runs", () => {
    const cloud = [plain("LLM_PROVIDER", "ollama-cloud"), secret("OLLAMA_API_KEY", true), plain("LLM_MODEL", "gpt-oss:120b")];
    const loading = row({ settings: cloud, llmOnLoadChecking: true }, "llm-provider");
    expect(shown(loading)).toEqual({ value: "Ollama Cloud · not checked yet", source: "own", lamp: "lit" });
    const passed = { ok: true as const, model: "gpt-oss:120b", message: "ok" };
    expect(row({ settings: cloud, llmCheck: passed }, "llm-provider").value).toBe("Ollama Cloud · gpt-oss:120b");
  });

  it("names every LLM Provider's key and the model among its Settings", () => {
    const r = row({ settings: anthropic() }, "llm-provider");
    expect(r.settingLabels).toEqual(expect.arrayContaining(["LLM Provider", "Groq API key", "Ollama base URL", "Model"]));
  });
});

describe("settingsBoard: the LLM Provider's advanced settings", () => {
  const advanced = (...settings: SettingView[]) => row({ settings: [...anthropic(), ...settings] }, "llm-advanced");

  it("is unlit on defaults, and shows the Fallback Provider and how many more are set", () => {
    expect(shown(advanced(plain("FALLBACK_LLM_PROVIDER", ""), plain("GROQ_VISION_MODEL", null)))).toEqual({
      value: "defaults",
      source: "own",
      lamp: "unlit",
    });
    expect(shown(advanced(plain("FALLBACK_LLM_PROVIDER", "groq"), plain("GROQ_VISION_MODEL", "llava")))).toEqual({
      value: "Fallback Groq · 1 more",
      source: "own",
      lamp: "lit",
    });
    expect(advanced(plain("FALLBACK_LLM_PROVIDER", ""), plain("GROQ_VISION_MODEL", "llava")).value).toBe("1 set");
  });

  it("shows the Fallback Provider's failed on-load check red, with its reason, and checking while it runs (#88)", () => {
    const settings = [...anthropic(), plain("FALLBACK_LLM_PROVIDER", "groq")];
    const llmOnLoad = {
      provider: { state: "ok" as const, message: "m", checkedAt: "2026-12-01T00:00:00Z" },
      fallback: { state: "failed" as const, reason: "bad-key" as const, message: "m", checkedAt: "2026-12-01T00:00:00Z" },
    };
    expect(shown(row({ settings, llmOnLoad }, "llm-advanced"))).toEqual({ value: "Fallback Groq · key refused", source: "own", lamp: "failing" });
    expect(row({ settings, llmOnLoadChecking: true }, "llm-advanced").lamp).toBe("checking");
    const cloud = [...anthropic(), plain("FALLBACK_LLM_PROVIDER", "ollama-cloud")];
    expect(shown(row({ settings: cloud, llmOnLoadChecking: true }, "llm-advanced"))).toEqual({
      value: "Fallback Ollama Cloud · not checked yet",
      source: "own",
      lamp: "lit",
    });
    expect(row({ settings: anthropic(), llmOnLoadChecking: true }, "llm-advanced").lamp).not.toBe("checking");
  });

  it("names the Fallback Provider and Vision Models among its Settings", () => {
    expect(advanced().settingLabels).toEqual(expect.arrayContaining(["Fallback Provider", "Groq Vision Model"]));
  });
});

describe("settingsBoard: switches and keys", () => {
  it("shows which alert delivery channels are set up (#165), Telegram only with its bot and its chat", () => {
    const channels = (url: string | null, token: boolean, chat: string | null) => [
      plain("NTFY_TOPIC_URL", url),
      secret("NTFY_ACCESS_TOKEN", false),
      secret("TELEGRAM_BOT_TOKEN", token),
      plain("TELEGRAM_CHAT_ID", chat),
    ];
    expect(shown(row({ settings: channels(null, false, null) }, "alert-delivery"))).toEqual({ value: "in the app only", source: "own", lamp: "unlit" });
    expect(shown(row({ settings: channels("https://ntfy.sh/a", true, "42") }, "alert-delivery"))).toEqual({
      value: "ntfy · Telegram",
      source: "own",
      lamp: "lit",
    });
    expect(row({ settings: channels(null, true, null) }, "alert-delivery").value).toBe("in the app only");
    expect(row({ settings: channels(null, false, null) }, "alert-delivery").settingLabels).toEqual(expect.arrayContaining(["ntfy topic URL", "Telegram"]));
  });

  it("shows the Trading Switch on or off, and locked when set by environment", () => {
    expect(shown(row({ settings: [plain("TRADING_ENABLED", "true", "default")] }, "trading-switch"))).toEqual({
      value: "on",
      source: "own",
      lamp: "lit",
    });
    expect(shown(row({ settings: [plain("TRADING_ENABLED", "false")] }, "trading-switch"))).toEqual({
      value: "off",
      source: "own",
      lamp: "unlit",
    });
    expect(shown(row({ settings: [plain("TRADING_ENABLED", "false", "env")] }, "trading-switch"))).toEqual({
      value: "off",
      source: "env",
      lamp: "locked",
    });
  });

  it("shows the server's keys set or not", () => {
    expect(shown(row({ settings: [secret("FINNHUB_API_KEY", true)] }, "finnhub"))).toEqual({
      value: "set",
      source: "server",
      lamp: "lit",
    });
    expect(shown(row({ settings: [secret("BARGO_API_KEY", false)] }, "bargo"))).toEqual({
      value: "not set",
      source: "server",
      lamp: "unlit",
    });
    expect(shown(row({ settings: [secret("FINNHUB_API_KEY", true, "env")] }, "finnhub"))).toEqual({
      value: "set",
      source: "env",
      lamp: "locked",
    });
  });

  // ADR-0008, ADR-0010, ADR-0015 (#86): a missing or refused key shows on the paid Plugins it
  // unlocks, never on the License Key's own row or any other.
  it("shows only the paid Plugins' rows failing when the License Key is missing or refused", () => {
    const free = plugin("free");
    const others = (input: Partial<SettingsBoardInput>) =>
      settingsBoard({ admin: true, ...input })
        .flatMap((g) => g.rows)
        .filter((r) => r.id !== "plugins/paid" && r.lamp === "failing")
        .map((r) => r.id);
    const set = secret("ELDORADO_LICENSE_KEY", true);
    const unset = secret("ELDORADO_LICENSE_KEY", false);

    const refused = { settings: [set], plugins: [plugin("paid", { status: "not-included" }), free] };
    expect(row(refused, "plugins/paid").lamp).toBe("failing");
    expect(shown(row(refused, "license-key"))).toEqual({ value: "set", source: "server", lamp: "lit" });
    expect(others(refused)).toEqual([]);

    const missing = { settings: [unset], plugins: [plugin("paid", { status: "missing-key" }), free] };
    expect(row(missing, "plugins/paid").lamp).toBe("failing");
    expect(shown(row(missing, "license-key"))).toEqual({ value: "not set", source: "server", lamp: "unlit" });
    expect(others(missing)).toEqual([]);

    expect(row({ settings: [set], plugins: [plugin("paid", { status: "active" })] }, "license-key").lamp).toBe("lit");
    expect(row({ settings: [set], checking: ["license-key"] }, "license-key").lamp).toBe("checking");
  });

  it("shows Shared AI on or off", () => {
    expect(row({ settings: [plain("SHARED_AI", "true")] }, "shared-ai")).toMatchObject({ value: "on", lamp: "lit" });
    expect(row({ settings: [plain("SHARED_AI", "false", "default")] }, "shared-ai")).toMatchObject({
      value: "off",
      lamp: "unlit",
      source: "server",
    });
  });

  it("shows nothing and an unlit lamp while the Settings haven't loaded", () => {
    expect(shown(row({}, "finnhub"))).toEqual({ value: "", source: "server", lamp: "unlit" });
    expect(shown(row({}, "llm-provider"))).toEqual({ value: "", source: "own", lamp: "unlit" });
  });
});

describe("settingsBoard: Plugins", () => {
  const at = "2026-12-01T00:00:00Z";

  it("shows a Broker Plugin's connection as the User's own", () => {
    const broker = (over: Partial<PluginView>) => row({ plugins: [brokerPlugin("tasty", over)] }, "brokers/tasty");
    expect(shown(broker({ connection: { state: "ok", message: "", checkedAt: at } }))).toEqual({
      value: "connected",
      source: "own",
      lamp: "lit",
    });
    expect(shown(broker({ connection: { state: "failed", message: "tastytrade refused the credentials.", checkedAt: at } }))).toEqual({
      value: "tastytrade refused the credentials.",
      source: "own",
      lamp: "failing",
    });
    // A check that gave no answer in time (#88).
    const timedOut = { state: "failed" as const, message: "The check failed: no answer within 15 seconds", checkedAt: at, reason: "unreachable" as const };
    expect(shown(broker({ connection: timedOut }))).toEqual({ value: "unreachable", source: "own", lamp: "failing" });
    expect(shown(broker({ connection: { state: "not-checked" } }))).toEqual({
      value: "not checked yet",
      source: "own",
      lamp: "lit",
    });
    expect(broker({}).settingLabels).toEqual(["@acme/plugin-tasty", "Username", "Trade Grant"]);
    expect(row({ plugins: [brokerPlugin("tasty")], checking: ["brokers/tasty"] }, "brokers/tasty").lamp).toBe("checking");
  });

  it("shows a Broker Plugin missing the User's credentials unlit, and one set by environment locked", () => {
    const base = brokerPlugin("tasty");
    const [username] = base.settings;
    const missing = { ...base, settings: [{ ...username, missing: true, value: null }] } as PluginView;
    expect(shown(row({ plugins: [missing] }, "brokers/tasty"))).toEqual({ value: "not set", source: "own", lamp: "unlit" });
    const env = { ...base, tradeGrant: undefined, settings: [{ ...username, source: "env", editable: false }] } as PluginView;
    expect(shown(row({ plugins: [env] }, "brokers/tasty"))).toEqual({ value: "set", source: "env", lamp: "locked" });
  });

  it("shows a Plugin's server row from its switch and status", () => {
    const server = (over: Partial<PluginView>) => shown(row({ plugins: [plugin("news", over)] }, "plugins/news"));
    expect(server({ enabled: false })).toEqual({ value: "off", source: "server", lamp: "unlit" });
    expect(server({ needsSetup: true })).toEqual({ value: "needs setup", source: "server", lamp: "unlit" });
    expect(server({ connection: { state: "ok", message: "", checkedAt: at } })).toEqual({
      value: "connected",
      source: "server",
      lamp: "lit",
    });
    expect(server({ connection: { state: "not-checked" } })).toEqual({
      value: "on, not checked",
      source: "server",
      lamp: "lit",
    });
    expect(server({ status: "unreachable" })).toEqual({ value: "failed", source: "server", lamp: "failing" });
    expect(server({ source: "env", editable: false })).toEqual({ value: "on", source: "env", lamp: "locked" });
    expect(row({ plugins: [plugin("news")], checking: ["plugins/news"] }, "plugins/news").lamp).toBe("checking");
  });
});

describe("settingsBoard: Profile and Users", () => {
  it("counts passkeys and API Tokens, unlit with none", () => {
    const passkey = { id: "p", name: "Mac", addedAt: "2026-01-01", lastUsedAt: null };
    expect(shown(row({ passkeys: [passkey, { ...passkey, id: "q" }] }, "passkeys"))).toEqual({
      value: "2 passkeys",
      source: "own",
      lamp: "lit",
    });
    expect(row({ passkeys: [] }, "passkeys")).toMatchObject({ value: "none", lamp: "unlit" });
    const token = { id: 1, name: "t", scope: "read" as const, createdAt: "2026-01-01", expiresAt: null, lastUsedAt: null };
    const expired = { ...token, id: 2, expiresAt: "2026-01-02T00:00:00Z" };
    expect(row({ apiTokens: [token, expired], now: Date.parse("2026-06-01") }, "api-tokens")).toMatchObject({
      value: "1 token",
      lamp: "lit",
    });
    expect(row({ apiTokens: [] }, "api-tokens")).toMatchObject({ value: "none", lamp: "unlit" });
  });

  it("always has a password and this session", () => {
    expect(shown(row({}, "password"))).toEqual({ value: "set", source: "own", lamp: "lit" });
    expect(shown(row({}, "sessions"))).toEqual({ value: "signed in", source: "own", lamp: "lit" });
  });

  it("shows Sign-up mode, lit while people can sign up", () => {
    expect(shown(row({ settings: [plain("SIGN_UP_MODE", "closed", "default")] }, "sign-up"))).toEqual({
      value: "Closed",
      source: "server",
      lamp: "unlit",
    });
    expect(row({ settings: [plain("SIGN_UP_MODE", "invite")] }, "sign-up")).toMatchObject({ value: "Invite", lamp: "lit" });
    expect(row({ settings: [plain("SIGN_UP_MODE", "open", "env")] }, "sign-up")).toMatchObject({
      value: "Open",
      source: "env",
      lamp: "locked",
    });
  });

  it("counts the Users", () => {
    const user = { id: 1, username: "a", role: "admin" as const, disabled: false, mustChangePassword: false, createdAt: "" };
    const users = { users: [user, { ...user, id: 2 }], signUpMode: "closed" as const, maxUsers: { value: null, editable: true } };
    expect(shown(row({ users }, "users"))).toEqual({ value: "2 Users", source: "server", lamp: "lit" });
  });

  it("shows the Market data order as the plugins config's or a custom one", () => {
    const kind = { kind: "quotes" as const, order: "default" as const, sources: [{ id: "y", name: "Yahoo", enabled: true }] };
    expect(shown(row({ marketData: [kind] }, "market-data-order"))).toEqual({
      value: "default",
      source: "server",
      lamp: "lit",
    });
    expect(row({ marketData: [{ ...kind, order: "stored" }] }, "market-data-order").value).toBe("custom");
    expect(row({ marketData: [] }, "market-data-order")).toMatchObject({ value: "no sources", lamp: "unlit" });
    expect(row({ marketData: [kind] }, "market-data-order").settingLabels).toEqual(["Quotes", "Yahoo"]);
  });
});

describe("filterSettingsBoard", () => {
  const board = settingsBoard({
    admin: true,
    settings: [...anthropic(), secret("FINNHUB_API_KEY", true), plain("SIGN_UP_MODE", "invite")],
    plugins: [plugin("news")],
  });
  const ids = (query: string) => filterSettingsBoard(board, query).map((g) => [g.id, g.rows.map((r) => r.id)]);

  it("keeps the whole board for an empty query", () => {
    expect(filterSettingsBoard(board, "  ")).toEqual(board);
  });

  it("matches an item's label, ignoring case", () => {
    expect(ids("PASSKEY")).toEqual([["personal", ["passkeys"]]]);
  });

  it("matches the label of a Setting inside an item", () => {
    expect(ids("groq api")).toEqual([["personal", ["llm-provider"]]]);
  });

  it("matches an item's value, keeping groups in order and dropping empty ones", () => {
    expect(ids("invite")).toEqual([["server", ["sign-up"]]]);
    expect(ids("claude-sonnet")).toEqual([["personal", ["llm-provider"]]]);
    expect(ids("key").map(([g]) => g)).toEqual(["personal", "server"]);
  });

  it("keeps nothing when nothing matches", () => {
    expect(ids("zzz")).toEqual([]);
  });

  // #86: a long Plugin list still finds one by name.
  it("finds one Plugin by name among many", () => {
    const names = ["Alpaca", "Benzinga", "Coinbase", "Databento", "Finviz", "Intrinio", "Polygon", "Quiver", "Tiingo", "Unusual Whales", "Zacks", "Nasdaq"];
    const many = settingsBoard({
      admin: true,
      plugins: names.map((name, i) => plugin(`p${i}`, { name })),
    });
    const server = many.find((g) => g.id === "server")!;
    expect(server.rows.filter((r) => r.id.startsWith("plugins/"))).toHaveLength(12);
    expect(filterSettingsBoard(many, "unusual").map((g) => g.rows.map((r) => r.label))).toEqual([["Unusual Whales"]]);
    expect(filterSettingsBoard(many, "TIINGO").flatMap((g) => g.rows.map((r) => r.href))).toEqual(["/settings/plugins/p8"]);
  });

  // #87: a Plugin's name is its npm package name, which the board would cut short; its row is
  // named without the scope and the el-dorado-plugin- prefix, and a filter still finds it by the
  // package name. #92: a Broker Plugin's Server row ends in "Plugin", so no two rows share a name.
  it("names a Plugin's rows without its package scope and prefix, still found by its package name", () => {
    const tasty = brokerPlugin("tastytrade", { name: "@crimsoncowlabs/el-dorado-plugin-tastytrade" });
    const paper = plugin("paper", { name: "el-dorado-plugin-paper-broker" });
    const plainName = plugin("x", { name: "Unusual Whales" });
    const groups = settingsBoard({ admin: true, plugins: [tasty, paper, plainName] });
    const label = (id: string) => groups.flatMap((g) => g.rows).find((r) => r.id === id)?.label;
    expect(label("brokers/tastytrade")).toBe("tastytrade");
    expect(label("plugins/tastytrade")).toBe("tastytrade Plugin");
    expect(label("plugins/paper")).toBe("paper-broker");
    expect(label("plugins/x")).toBe("Unusual Whales");
    expect(filterSettingsBoard(groups, "crimsoncowlabs/el-dorado-plugin-tasty").flatMap((g) => g.rows.map((r) => r.id))).toEqual([
      "brokers/tastytrade",
      "plugins/tastytrade",
    ]);
    expect(filterSettingsBoard(groups, "tastytrade").flatMap((g) => g.rows.map((r) => r.label))).toEqual([
      "tastytrade",
      "tastytrade Plugin",
    ]);
  });

  it("keeps a Broker Plugin's Server row name while it is off and has no Broker row", () => {
    const off = brokerPlugin("tastytrade", { name: "@crimsoncowlabs/el-dorado-plugin-tastytrade", enabled: false });
    const rows = settingsBoard({ admin: true, plugins: [off] }).flatMap((g) => g.rows);
    expect(rows.find((r) => r.id === "brokers/tastytrade")).toBeUndefined();
    expect(rows.find((r) => r.id === "plugins/tastytrade")?.label).toBe("tastytrade Plugin");
  });

  it("gives no two rows the same name", () => {
    const groups = settingsBoard({ admin: true, plugins: [brokerPlugin("tasty"), plugin("grant", { tradeGrant: true }), plugin("news")] });
    const labels = groups.flatMap((g) => g.rows.map((r) => r.label));
    expect(new Set(labels).size).toBe(labels.length);
  });
});

describe("settingsBoard: every row", () => {
  const everything = settingsBoard({ admin: true, plugins: [brokerPlugin("tasty"), plugin("news")] });
  const rows = everything.flatMap((g) => g.rows);

  it("lists the fixed items in PERSONAL_ITEMS and SERVER_ITEMS order, which settingsItemOf knows", () => {
    const fixed = (group: string) => rows.filter((r) => r.group === group && !r.id.includes("/")).map((r) => r.id);
    expect(fixed("personal")).toEqual(PERSONAL_ITEMS);
    expect(fixed("server")).toEqual(SERVER_ITEMS);
  });

  it("shows checking on any row while its check runs", () => {
    const ids = rows.map((r) => r.id);
    const checked = settingsBoard({ admin: true, plugins: [brokerPlugin("tasty"), plugin("news")], checking: ids });
    expect(checked.flatMap((g) => g.rows).every((r) => r.lamp === "checking")).toBe(true);
  });

  // #87: the lamp goes out while a row saves, and relights when the save is done.
  it("shows saving on a row while its panel saves, over a check, a failure or the environment", () => {
    const failed = { ok: false as const, reason: "bad-key" as const, message: "Bad key" };
    const saving = row(
      { settings: anthropic(), llmCheck: failed, checking: ["llm-provider"], saving: ["llm-provider"] },
      "llm-provider"
    );
    expect(saving.lamp).toBe("saving");
    expect(row({ settings: anthropic(), saving: ["llm-advanced"] }, "llm-provider").lamp).toBe("lit");
  });
});

// #91: a row whose data failed to load claims nothing: it reads "couldn't load" under the
// `unknown` lamp, never an unlit "not set", until its data loads.
describe("settingsBoard: data that couldn't load", () => {
  const unknown = { value: "couldn't load", lamp: "unknown" };

  it("shows the LLM Provider rows unknown when the Settings couldn't load, and their real state once they do", () => {
    expect(row({ failed: ["settings"] }, "llm-provider")).toMatchObject(unknown);
    expect(row({ failed: ["settings"] }, "llm-advanced")).toMatchObject(unknown);
    // A refetch that failed over an earlier answer: still nothing to claim.
    expect(row({ settings: anthropic(), failed: ["settings"] }, "llm-provider")).toMatchObject(unknown);
    expect(row({ settings: anthropic() }, "llm-provider")).toMatchObject({ value: "Anthropic · claude-sonnet", lamp: "lit" });
  });

  it("shows the LLM Provider unknown without a key of its own while Shared AI's lending couldn't load", () => {
    const noKey = anthropic({ key: secret("ANTHROPIC_API_KEY", false) });
    expect(row({ settings: noKey, failed: ["ai"] }, "llm-provider")).toMatchObject(unknown);
    // Even over a held answer that it did.
    const shared = { available: true, source: "shared" as const, sharedAi: true, ownIsServers: false };
    expect(row({ settings: noKey, ai: shared, failed: ["ai"] }, "llm-provider")).toMatchObject(unknown);
    // With a key of its own, Shared AI doesn't matter.
    expect(row({ settings: anthropic(), failed: ["ai"] }, "llm-provider").lamp).toBe("lit");
  });

  it("shows a ChatGPT sign-in's LLM Provider unknown while the sign-in's status couldn't load", () => {
    const codex = [plain("LLM_PROVIDER", "openai-codex"), plain("LLM_MODEL", "gpt-5")];
    expect(row({ settings: codex, failed: ["providerSignIn"] }, "llm-provider")).toMatchObject(unknown);
  });

  it("shows every row the Settings feed unknown when they couldn't load", () => {
    for (const id of ["trading-switch", "finnhub", "license-key", "shared-ai", "bargo", "sign-up"]) {
      expect(row({ failed: ["settings"] }, id)).toMatchObject(unknown);
    }
    // Sign-up's mode also comes with the Users.
    const users = { users: [], signUpMode: "open" as const, maxUsers: { value: null, editable: true } };
    expect(row({ failed: ["settings"], users }, "sign-up").value).toBe("Open");
  });

  it("shows a Plugin's rows unknown when the Plugins list couldn't load, and their state once it does", () => {
    const plugins = [brokerPlugin("tasty"), plugin("news")];
    expect(row({ plugins, failed: ["plugins"] }, "plugins/news")).toMatchObject(unknown);
    expect(row({ plugins, failed: ["plugins"] }, "brokers/tasty")).toMatchObject(unknown);
    expect(row({ plugins }, "plugins/news")).toMatchObject({ value: "on", lamp: "lit" });
  });

  it("shows the lists unknown when they couldn't load", () => {
    expect(row({ passkeys: null }, "passkeys")).toMatchObject(unknown);
    expect(row({ failed: ["apiTokens"] }, "api-tokens")).toMatchObject(unknown);
    expect(row({ failed: ["users"] }, "users")).toMatchObject(unknown);
    expect(row({ failed: ["marketData"] }, "market-data-order")).toMatchObject(unknown);
  });

  it("leaves rows fed by data that loaded alone", () => {
    expect(row({ settings: anthropic(), failed: ["plugins"] }, "llm-provider").lamp).toBe("lit");
    expect(row({ failed: ["settings"] }, "password")).toMatchObject({ value: "set", lamp: "lit" });
  });

  it("still shows a save or a check under way over unknown", () => {
    expect(row({ failed: ["settings"], saving: ["finnhub"] }, "finnhub").lamp).toBe("saving");
    expect(row({ failed: ["settings"], checking: ["llm-provider"] }, "llm-provider").lamp).toBe("checking");
  });
});

describe("settingsBoard: set by environment", () => {
  it("locks each Setting-backed row whose Settings all come from the environment", () => {
    const env = [
      plain("FALLBACK_LLM_PROVIDER", "groq", "env"),
      plain("SHARED_AI", "true", "env"),
      secret("BARGO_API_KEY", true, "env"),
      secret("ELDORADO_LICENSE_KEY", true, "env"),
      plain("SIGN_UP_MODE", "invite", "env"),
      plain("MAX_USERS", "10", "env"),
    ];
    for (const id of ["llm-advanced", "shared-ai", "bargo", "license-key", "sign-up"]) {
      expect(row({ settings: env }, id)).toMatchObject({ source: "env", lamp: "locked" });
    }
  });

  it("keeps a row the User's own while something in it can still be changed", () => {
    const settings = [
      plain("LLM_PROVIDER", "anthropic", "env"),
      secret("ANTHROPIC_API_KEY", true, "env"),
      plain("LLM_MODEL", null, "default"),
    ];
    expect(shown(row({ settings }, "llm-provider"))).toEqual({ value: "Anthropic", source: "own", lamp: "lit" });
    const signUp = [plain("SIGN_UP_MODE", "open", "env"), plain("MAX_USERS", null, "default")];
    expect(row({ settings: signUp }, "sign-up")).toMatchObject({ source: "server", lamp: "lit" });
  });
});

// #219: the board's items, names, groups and URLs are the settings catalogue's, which the server
// reads too, so an item the board shows and the catalogue doesn't have would be one the AI
// assistant can't describe or link to.
describe("settingsBoard: the settings catalogue", () => {
  const plugins = [
    brokerPlugin("tasty"),
    plugin("grant-only", { tradeGrant: true }),
    brokerPlugin("off", { enabled: false }),
    plugin("news"),
  ];

  for (const admin of [true, false]) {
    it(`shows ${admin ? "an Admin" : "a User who isn't an Admin"} exactly the catalogue's items, named, grouped and linked as it has them`, () => {
      const rows = settingsBoard({ admin, plugins }).flatMap((g) => g.rows);
      const catalogue = settingsCatalogue({ admin, plugins: plugins.map(cataloguePlugin) });
      expect(rows.map((r) => ({ id: r.id, name: r.label, group: r.group, href: r.href }))).toEqual(
        catalogue.map((i) => ({ id: i.id, name: i.name, group: i.group, href: i.href }))
      );
    });
  }

  it("knows how to draw every fixed item in the catalogue, and no other", () => {
    expect([...BOARD_FIXED_ITEMS].sort()).toEqual(FIXED_SETTINGS_ITEMS.map((i) => i.id).sort());
  });

  it("opens every item in the catalogue at its own URL", () => {
    for (const item of settingsCatalogue({ admin: true, plugins: plugins.map(cataloguePlugin) })) {
      expect(settingsItemOf(item.href), item.id).toEqual({ id: item.id });
    }
  });
});
