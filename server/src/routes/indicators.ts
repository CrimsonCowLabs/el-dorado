// The Indicators HTTP API (#162, ADR-0028), behind the X-Api-Key check. Every value a chart draws
// for an Indicator is calculated here, by the same code the server uses on its own
// (indicators/registry.ts), so the chart and a Price Alert (#171) see the same values.
//
//   GET  /api/indicators            -> { indicators: [...] } every one usable now, without its code
//   POST /api/indicators/lookback   { indicators: [{ indicator, params, source? }] } -> { bars }
//        the warmup bars the chart loads before its first drawn bar: the longest lookback, a
//        chain's (#209) its lookbacks added up
//   POST /api/indicators/calculate  { bars: [[time, open, high, low, close, volume], ...],
//        anchor?: time, indicators: [{ indicator, params, source? }] }
//        -> { results: [{ values: { <output>: [value | null, ...] } } | { error }] }, in order,
//        one value per bar, and as many past the last as an Indicator's `ahead` asks (#163). `anchor` is the time of the Chart Window's first bar (VWAP's start).
//        One Indicator that can't be calculated is an `error` in its place, never a failed request.
//        `source` (#209, indicators/chain.ts) is another Indicator's output it is calculated from,
//        `{ indicator, params, output, source? }`, calculated first; each is calculated once.
//   GET  /api/indicators/:key/values?symbol=AAPL&range=6M[&interval=][&sessions=][&params={}][&source={}]
//        -> { bars: [...], values: {...} } over the Chart Window's own bars, read on the server
//        (`symbol` may be a Spread's expression, #210: its bars are worked out from its symbols')
import express, { Router, type Express } from "express";
import type { IndicatorBar } from "@crimsoncowlabs/el-dorado-plugin-api";
import { requireApiKey } from "../auth.js";
import { priceHistory, windowAt } from "../priceHistory.js";
import { calculateForSymbol, IndicatorUnavailableError, type ReadHistory } from "../indicators/forSymbol.js";
import { anchorIndex, IndicatorParamsError, type IndicatorRegistry, type RegisteredIndicator } from "../indicators/registry.js";
import { SpreadError, spreadErrorBody } from "../spreads.js";
import { chainCalculator, chainLookback, chainShapeProblem, type IndicatorChainSpec, type IndicatorSourceSpec } from "../indicators/chain.js";

/** The most bars one calculation takes: a chart scrolled back a long way holds a few thousand. */
export const MAX_CALCULATE_BARS = 20_000;
/** The most Indicators one request names. */
export const MAX_INDICATORS_PER_REQUEST = 50;

/** An Indicator as the chart's dialog lists it: its definition without its code. */
export function describeIndicator({ key, pluginId, definition }: RegisteredIndicator) {
  return {
    key,
    ...(pluginId !== undefined && { pluginId }),
    name: definition.name,
    shortName: definition.shortName ?? definition.name,
    ...(definition.description !== undefined && { description: definition.description }),
    placement: definition.placement,
    parameters: definition.parameters,
    outputs: definition.outputs,
    ...(definition.fills !== undefined && { fills: definition.fills }),
  };
}

const isObject = (v: unknown): v is Record<string, unknown> => typeof v === "object" && v !== null && !Array.isArray(v);

/** The `indicators` of a request body, or null when it isn't a list of `{ indicator, params,
 * source? }`, each source a chain's (chainShapeProblem). */
function readSpecs(raw: unknown): IndicatorChainSpec[] | null {
  if (!Array.isArray(raw) || raw.length > MAX_INDICATORS_PER_REQUEST) return null;
  if (!raw.every((s) => isObject(s) && typeof s.indicator === "string" && chainShapeProblem(s) === null)) return null;
  return raw as IndicatorChainSpec[];
}

/** The posted bars, or null when they aren't `[time, open, high, low, close, volume]` rows of finite numbers. */
function readBars(raw: unknown): IndicatorBar[] | null {
  if (!Array.isArray(raw) || raw.length > MAX_CALCULATE_BARS) return null;
  const bars: IndicatorBar[] = [];
  for (const row of raw) {
    if (!Array.isArray(row) || row.length !== 6 || !row.every((v) => typeof v === "number" && Number.isFinite(v))) return null;
    const [time, open, high, low, close, volume] = row as number[];
    bars.push({ time, open, high, low, close, volume });
  }
  return bars;
}

function message(err: unknown): string {
  return err instanceof Error ? err.message : String(err);
}

export function indicatorsRouter(registry: IndicatorRegistry, readHistory: ReadHistory) {
  const router = Router();

  router.get("/", (_req, res) => {
    res.json({ indicators: registry.list().map(describeIndicator) });
  });

  router.post("/lookback", (req, res) => {
    const specs = readSpecs(req.body?.indicators);
    if (!specs) return res.status(400).json({ error: `Send indicators: a list of up to ${MAX_INDICATORS_PER_REQUEST} { indicator, params, source? }.` });
    let bars = 0;
    for (const spec of specs) {
      try {
        bars = Math.max(bars, chainLookback(registry, spec));
      } catch {
        // One that can't be drawn needs no warmup bars; its parameters are refused by
        // /calculate too, which says why.
      }
    }
    res.json({ bars });
  });

  router.post("/calculate", async (req, res) => {
    const specs = readSpecs(req.body?.indicators);
    if (!specs) return res.status(400).json({ error: `Send indicators: a list of up to ${MAX_INDICATORS_PER_REQUEST} { indicator, params, source? }.` });
    const bars = readBars(req.body?.bars);
    if (!bars) {
      return res.status(400).json({ error: `Send bars: up to ${MAX_CALCULATE_BARS} rows of [time, open, high, low, close, volume].` });
    }
    const anchorTime: unknown = req.body?.anchor;
    const anchor = anchorIndex(bars, typeof anchorTime === "number" ? anchorTime : undefined);
    // One calculator for the request, so a source the chart also shows is calculated once.
    const calculate = chainCalculator(registry, bars, anchor);
    const results = await Promise.all(
      specs.map(async (spec) => {
        if (!registry.get(spec.indicator)) return { error: new IndicatorUnavailableError(spec.indicator).message };
        try {
          return { values: await calculate(spec) };
        } catch (err) {
          return { error: message(err) };
        }
      })
    );
    res.json({ results });
  });

  router.get("/:key/values", async (req, res) => {
    const symbol = String(req.query.symbol ?? "").trim().toUpperCase();
    if (!symbol) return res.status(400).json({ error: "Name the symbol: ?symbol=AAPL." });
    const range = String(req.query.range ?? "6M");
    const interval = req.query.interval === undefined ? undefined : String(req.query.interval);
    const window = windowAt(range, interval);
    if (window === null) return res.status(400).json({ error: `interval ${interval} isn't served on range ${range}` });
    const sessions = String(req.query.sessions ?? "core");
    if (sessions !== "core" && sessions !== "all") return res.status(400).json({ error: 'sessions must be "core" or "all"' });
    let params: unknown;
    try {
      params = req.query.params === undefined ? {} : JSON.parse(String(req.query.params));
    } catch {
      return res.status(400).json({ error: "params must be a JSON object of parameter values." });
    }
    let source: unknown;
    try {
      source = req.query.source === undefined ? undefined : JSON.parse(String(req.query.source));
    } catch {
      return res.status(400).json({ error: "source must be a JSON object: { indicator, params, output }." });
    }
    const problem = source === undefined ? null : chainShapeProblem({ source });
    if (problem) return res.status(400).json({ error: problem });
    try {
      res.json(
        await calculateForSymbol(registry, readHistory, {
          symbol,
          window,
          sessions,
          indicator: req.params.key,
          params: isObject(params) ? params : {},
          ...(source !== undefined && { source: source as IndicatorSourceSpec }),
        })
      );
    } catch (err) {
      if (err instanceof IndicatorUnavailableError) return res.status(404).json({ error: err.message });
      if (err instanceof IndicatorParamsError) return res.status(400).json({ error: err.message });
      if (err instanceof SpreadError) return res.status(400).json(spreadErrorBody(err));
      console.error("[indicators]", req.path, message(err));
      res.status(502).json({ error: message(err) });
    }
  });

  return router;
}

/** The history the server's own calculations read: /history's, warmup bars included. */
export const liveHistory: ReadHistory = (symbol, window, sessions, warmup) =>
  priceHistory.getHistoryWithFreshness(symbol, window, sessions, warmup);

/** Mounts the Indicators API at /api/indicators behind the X-Api-Key check, ahead of the blanket
 * express.json(), whose 100 KB cap a long chart's bars could pass. */
export function mountIndicatorRoutes(app: Express, registry: IndicatorRegistry, readHistory: ReadHistory = liveHistory): void {
  app.use("/api/indicators", requireApiKey, express.json({ limit: "4mb" }), indicatorsRouter(registry, readHistory));
}
