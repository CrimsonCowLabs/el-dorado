// @ts-check
// The example plugin's server entry. Plain JavaScript (type-checked through JSDoc) so the API
// server can import it as-is, in dev and from the compiled dist/, with no build step.
//
// Registers:
//   - the AI tool `example_market_proverb` -- a free feature: always answered locally, no
//     license key or network call involved, unaffected by anything below.
//   - GET /api/plugins/example/proverb[?topic=risk|trend|patience|crowd]  (behind the API key)
//     -- the "premium" half of this plugin (ADR-0008, eodgooch/OpenTerminal#146): proxied through the core's
//     hosted-API client to this plugin's own hosted API (a stub, see hostedApiStub.js, so
//     the whole path demonstrates without a real external service) instead of answered
//     locally, to show the License Key proxy end-to-end: key attached, cached briefly,
//     purged on 401/403, every failure classified into one reason for the widget, and a
//     Deprecation response header surfaced as a notice. Its hosted-API client declares the
//     statusPath "/status" (Plugin API 1.1.0, eodgooch/OpenTerminal#180), so the Plugins page shows its status.
//   - the Plugin Setting `topic` (Plugin API 1.1.0, eodgooch/OpenTerminal#177): "Proverb topic" on the
//     Plugins page. The tool and the route use it whenever the caller doesn't ask for a topic. It
//     is read with getSetting on every call, so changing it applies with no restart. It is
//     `required: true` (Plugin API 2.4.0, #40), so the page tags it "required"; its default
//     always sets it. Its `helpUrl` (Plugin API 2.4.0, #41) links the proverbs of each topic,
//     as Learn more in its ⓘ popover; the package `homepage`, this plugin's section of the
//     README, is the pane's Docs link.
//   - the Plugin Settings `sign_proverbs` and `signature` (Plugin API 2.4.0, #40): while signing
//     is on, the AI tool's proverbs carry the signature, which is required only then
//     (`required: { when }`), so switching signing on with no signature shows needs setup.
//   - a connection check (Plugin API 1.2.0, eodgooch/OpenTerminal#204) that asks its hosted API for a proverb,
//     and three setup steps (Plugin API 2.4.0, #42), one of each kind: an informational one
//     linking this plugin's README section, one ticked by its signature Setting (counted only
//     while Sign proverbs is on, so it unticks when signing is switched on with no signature),
//     and one ticked once Check finds the hosted API answering.
//     An older core has no registerSetupSteps; the plugin still loads there, without the guide.
//   - a demo Market Data Source (Plugin API 1.2.0, ADR-0011, eodgooch/OpenTerminal#193, eodgooch/OpenTerminal#194): quotes, Price Bars
//     and option chains (with greeks) for the made-up
//     symbol OTDEMO only (see demoQuotes.js). While the plugin is on, the core asks it first
//     for those, and the built-in sources serve every symbol it leaves out.
//   - a start-up count kept in its Plugin data directory (Plugin API 2.12.0, #150), starts.json
//     under `api.dataDir()`: every start of its server entry adds one, and keeps when it first
//     started. GET /api/plugins/example/starts reads it back, and the Proverbs page shows it, so
//     it can be seen to outlast a restart and switching the plugin off and on.
//   - an Indicator (Plugin API 2.12.0, #162), Momentum: each bar's close less the close Length
//     bars before, in a pane of its own. The chart's Indicators dialog lists it as
//     "Momentum (example)" while the plugin is on, and the server calculates it, as it does the
//     core's own Indicators.
//   - a Chart Overlay (Plugin API 2.12.0, #164), Proverbs: a proverb marked on the first day of each
//     of the last twelve months. The chart's Overlays menu lists it as "Proverbs (example)" while
//     the plugin is on, and hovering over or tapping a marker shows its proverb.
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import express from "express";
import { demoMarketDataSource } from "./demoQuotes.js";
import { TOPICS, pickProverb } from "./proverbs.js";

/** @typedef {{ topic: string; proverb: string; servedAt: string }} HostedProverb */

// No EXAMPLE_PLUGIN_HOSTED_BASE_URL set means no real (or stub) hosted API is configured, so
// this deliberately points at an address that can never resolve (RFC 2606's .invalid TLD)
// rather than guessing at a real-looking URL. The hosted client then reports "unreachable" --
// itself a correct demonstration of one of the four failure states, visible with zero setup.
// Point this at hostedApiStub.js's `baseUrl` (see that file's `node hostedApiStub.js`) to see
// the "ok" happy path, cache hits and the deprecation notice instead. `||`, not `??`: an empty
// value means unset, as it does for the app's own env vars.
const HOSTED_BASE_URL = process.env.EXAMPLE_PLUGIN_HOSTED_BASE_URL || "https://example-plugin.hosted.invalid";

/**
 * Maps a HostedApiResult onto this route's wire response: an HTTP status plus a JSON body
 * the widget's `State` union (web.tsx) is built to read -- `{status:"ok",...}` or
 * `{status:<HostedApiFailureReason>}`, always with `deprecated`. No proverb data ever
 * appears in the body on failure.
 *
 * @param {import("@crimsoncowlabs/el-dorado-plugin-api").HostedApiResult<HostedProverb>} result
 * @returns {{ httpStatus: number; body: Record<string, unknown> }}
 */
function toResponse(result) {
  if (result.ok) return { httpStatus: 200, body: { status: "ok", ...result.data, deprecated: result.deprecated } };
  // Mirrors llm/types.ts's isAuthError-driven 503-vs-502 split: invalid-key is a 401 (this
  // specific caller's credentials were rejected), rate-limited passes through the hosted
  // API's own 429, and missing-key/unreachable are both "this route can't serve you right
  // now" 503s -- none of these three are about *this* request being malformed.
  const httpStatus = { "missing-key": 503, "invalid-key": 401, "rate-limited": 429, unreachable: 503 }[result.reason];
  return { httpStatus, body: { status: result.reason, deprecated: result.deprecated } };
}

/**
 * The Plugins page's setup guide (Plugin API 2.4.0, #42), one step of each kind.
 * @type {import("@crimsoncowlabs/el-dorado-plugin-api").PluginSetupStep[]}
 */
export const SETUP_STEPS = [
  { text: "Read what the example plugin adds and how to try it.", url: "https://github.com/CrimsonCowLabs/el-dorado#try-the-example-plugin" },
  { text: "If you switch Sign proverbs on, enter the signature to sign with, and save.", settings: ["signature"] },
  { text: "Press Check to ask the hosted API for a proverb.", connected: true },
];

/** @typedef {{ count: number; firstStartedAt: string }} Starts */

/** The file in the plugin's data directory its start-up count is kept in. */
export const STARTS_FILE = "starts.json";

/**
 * The start-up count kept in `dir`, or null before the first start (or if the file isn't one
 * this plugin wrote).
 * @param {string} dir
 * @returns {Starts | null}
 */
export function readStarts(dir) {
  try {
    const starts = JSON.parse(readFileSync(join(dir, STARTS_FILE), "utf8"));
    return Number.isInteger(starts?.count) && typeof starts.firstStartedAt === "string" ? starts : null;
  } catch {
    return null;
  }
}

/**
 * Adds one start to the count kept in `dir` and returns it.
 * @param {string} dir
 * @param {Date} [now]
 * @returns {Starts}
 */
export function recordStart(dir, now = new Date()) {
  const before = readStarts(dir);
  const starts = { count: (before?.count ?? 0) + 1, firstStartedAt: before?.firstStartedAt ?? now.toISOString() };
  writeFileSync(join(dir, STARTS_FILE), JSON.stringify(starts));
  return starts;
}

/**
 * The example Indicator (Plugin API 2.12.0, #162): Momentum, each bar's close less the close
 * `length` bars before it, null until there is one.
 * @type {import("@crimsoncowlabs/el-dorado-plugin-api").IndicatorDefinition}
 */
export const MOMENTUM_INDICATOR = {
  id: "momentum",
  name: "Momentum (example)",
  shortName: "MOM",
  description: "The close less the close Length bars before. Registered by the example plugin.",
  placement: "pane",
  parameters: [{ key: "length", label: "Length", type: "integer", default: 10, min: 1, max: 500 }],
  outputs: [{ key: "momentum", label: "Momentum", color: "#4fc3f7" }],
  lookback: (params) => params.length,
  calculate: ({ bars, params }) => ({
    momentum: bars.map((bar, i) => (i >= params.length ? bar.close - bars[i - params.length].close : null)),
  }),
};

/** How many months back the example Chart Overlay marks. */
export const PROVERB_MONTHS = 12;

/**
 * The example Chart Overlay's events (Plugin API 2.12.0, #164): a proverb on the first day of
 * each of the last PROVERB_MONTHS months, this one's included, oldest first, the same for every
 * symbol, each month's topic in turn.
 *
 * @param {Date} [now]
 * @returns {import("@crimsoncowlabs/el-dorado-plugin-api").ChartOverlayEvent[]}
 */
export function proverbEvents(now = new Date()) {
  return Array.from({ length: PROVERB_MONTHS }, (_, i) => {
    const month = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth() - (PROVERB_MONTHS - 1 - i), 1));
    const { topic, proverb } = pickProverb(TOPICS[month.getUTCMonth() % TOPICS.length], () => 0);
    return { date: month.toISOString().slice(0, 10), title: `A ${topic} proverb`, details: [proverb] };
  });
}

/**
 * The example Chart Overlay (Plugin API 2.12.0, #164).
 * @type {import("@crimsoncowlabs/el-dorado-plugin-api").ChartOverlayDefinition}
 */
export const PROVERBS_OVERLAY = {
  id: "proverbs",
  name: "Proverbs (example)",
  description: "A market proverb on the first day of each month. Registered by the example plugin.",
  label: "P",
  color: "#ffd966",
  events: () => proverbEvents(),
};

/** @type {import("@crimsoncowlabs/el-dorado-plugin-api").ServerPluginEntry} */
export default function registerExamplePlugin(api) {
  // Plugin API 2.12.0 (#150): its own directory, DATA_DIR/plugins/example, kept between starts.
  const dataDir = api.dataDir();
  recordStart(dataDir);

  api.registerSetting({
    key: "topic",
    label: "Proverb topic",
    description: "What the proverb tool and widget talk about when not asked for a topic.",
    type: "select",
    options: [{ value: "any", label: "Any topic" }, ...TOPICS],
    default: "any",
    required: true,
    helpUrl: "https://github.com/CrimsonCowLabs/el-dorado/blob/main/plugins/example/proverbs.js",
  });
  api.registerSetting({
    key: "sign_proverbs",
    label: "Sign proverbs",
    description: "Whether the proverb tool's answers carry your signature.",
    type: "boolean",
  });
  api.registerSetting({
    key: "signature",
    label: "Signature",
    description: "The name the proverb tool signs with, while Sign proverbs is on.",
    type: "text",
    required: { when: { setting: "sign_proverbs", is: "true" } },
  });
  /** The signature to sign with, or undefined while signing is off or there is none. */
  const signature = () => (api.getSetting("sign_proverbs") === "true" ? api.getSetting("signature") || undefined : undefined);
  /** The topic from Settings, or undefined for any topic. */
  const settingTopic = () => {
    const topic = api.getSetting("topic");
    return topic === "any" ? undefined : topic;
  };

  api.registerAiTool({
    def: {
      name: "example_market_proverb",
      description:
        "Returns a classic market proverb, optionally about one topic. Provided by the El Dorado example plugin; use it when the user asks for a trading proverb or saying.",
      parameters: {
        type: "object",
        properties: {
          topic: { type: "string", description: "What the proverb should be about.", enum: [...TOPICS] },
        },
      },
    },
    run: async (args) => {
      const signedBy = signature();
      return { ...pickProverb(args.topic ?? settingTopic()), source: "El Dorado example plugin", ...(signedBy ? { signedBy } : {}) };
    },
  });

  // The statusPath (Plugin API 1.1.0, eodgooch/OpenTerminal#180) is where the hosted API answers whether the
  // License Key covers this plugin; the Plugins page shows that status and offers Check.
  const hostedClient = api.hostedApiClient(HOSTED_BASE_URL, { statusPath: "/status" });
  const router = express.Router();
  router.get("/proverb", async (req, res) => {
    const topic = typeof req.query.topic === "string" ? req.query.topic : settingTopic();
    const path = topic ? `/proverb?topic=${encodeURIComponent(topic)}` : "/proverb";
    /** @type {import("@crimsoncowlabs/el-dorado-plugin-api").HostedApiResult<HostedProverb>} */
    const result = await hostedClient.get(path);
    const { httpStatus, body } = toResponse(result);
    res.status(httpStatus).json(body);
  });
  // The start-up count, read from the plugin's data directory on every request.
  router.get("/starts", (_req, res) => {
    res.json(readStarts(dataDir) ?? { count: 0, firstStartedAt: null });
  });
  api.registerRouter(router);

  // Plugin API 1.2.0 (eodgooch/OpenTerminal#204): whether the hosted API serves a proverb, run on Check. The
  // setup guide's last step ticks once it does.
  api.registerConnectionCheck(async () => {
    const result = await hostedClient.get("/proverb");
    if (result.ok) return { ok: true, message: "The hosted API answered with a proverb." };
    return { ok: false, message: `The hosted API didn't answer with a proverb: ${result.reason}.` };
  });
  api.registerSetupSteps?.(SETUP_STEPS);

  // Plugin API 1.2.0 (ADR-0011, eodgooch/OpenTerminal#193, eodgooch/OpenTerminal#194): asked for quotes, Price Bars and option chains
  // before the built-in sources.
  api.registerMarketDataSource(demoMarketDataSource);

  // Plugin API 2.12.0 (#162): listed in the chart's Indicators dialog while the plugin is on.
  api.registerIndicator(MOMENTUM_INDICATOR);

  // Plugin API 2.12.0 (#164): listed in the chart's Overlays menu while the plugin is on.
  api.registerChartOverlay(PROVERBS_OVERLAY);
}
