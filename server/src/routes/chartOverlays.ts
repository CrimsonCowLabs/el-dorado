// The Chart Overlays HTTP API (#164, ADR-0028), behind the X-Api-Key check. The chart lists the
// Chart Overlays it can turn on, the core's and each switched-on Plugin's, and asks for a symbol's
// events from each one it has on.
//
//   GET /api/chart-overlays                         -> { overlays: [...] } every one usable now, without its code
//   GET /api/chart-overlays/:key/events?symbol=AAPL -> { events: [...] } checked (chartOverlays/registry.ts)
//       404 for one that isn't registered or whose Plugin is switched off; 502 with its `error` for
//       one whose events failed or weren't the shape; 400 for one that draws levels.
//   GET /api/chart-overlays/:key/levels?symbol=AAPL&choice=2027-01-15
//                                                   -> { lines, bands, choices, choice?, source?, delayed?, notes }
//       the levels of one that draws them (#192), at the setting picked, checked the same way;
//       400 for one that marks events.
import { Router, type Express } from "express";
import { currentUser, requireApiKey } from "../auth.js";
import { overlayEvents, overlayLevels, type ChartOverlayRegistry, type RegisteredChartOverlay } from "../chartOverlays/registry.js";
import { actAsUser } from "../plugins/actingUser.js";

/** A Chart Overlay as the chart's menu lists it: its definition without its code, and whether it
 * marks events or draws levels (#192), with the parts and setting a levels one has. */
export function describeChartOverlay({ key, pluginId, definition }: RegisteredChartOverlay) {
  return {
    key,
    ...(pluginId !== undefined && { pluginId }),
    name: definition.name,
    ...(definition.description !== undefined && { description: definition.description }),
    label: definition.label,
    color: definition.color,
    kind: definition.levels ? ("levels" as const) : ("events" as const),
    ...(definition.parts !== undefined && { parts: definition.parts.map(({ id, name }) => ({ id, name })) }),
    ...(definition.choiceName !== undefined && { choiceName: definition.choiceName }),
  };
}

const SYMBOL = /^[A-Z0-9^.\-=/]{1,20}$/;

export function chartOverlaysRouter(registry: ChartOverlayRegistry) {
  const router = Router();

  router.get("/", (_req, res) => {
    res.json({ overlays: registry.list().map(describeChartOverlay) });
  });

  router.get("/:key/events", async (req, res) => {
    const symbol = String(req.query.symbol ?? "").trim().toUpperCase();
    if (!SYMBOL.test(symbol)) return res.status(400).json({ error: "Name the symbol: ?symbol=AAPL." });
    const entry = registry.get(req.params.key);
    if (!entry) return res.status(404).json({ error: `The Chart Overlay "${req.params.key}" isn't registered, or its Plugin is switched off.` });
    if (!entry.definition.events) return res.status(400).json({ error: `The Chart Overlay "${entry.key}" draws levels: ask for /levels.` });
    try {
      // A Plugin's runs for the User whose chart asked, so its getSetting reads their Settings.
      const events = await actAsUser(currentUser(req).id, () => overlayEvents(entry.definition, { symbol }));
      res.json({ events });
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      console.error("[chart-overlays]", entry.key, symbol, message);
      res.status(502).json({ error: message });
    }
  });

  router.get("/:key/levels", async (req, res) => {
    const symbol = String(req.query.symbol ?? "").trim().toUpperCase();
    if (!SYMBOL.test(symbol)) return res.status(400).json({ error: "Name the symbol: ?symbol=AAPL." });
    const choice = typeof req.query.choice === "string" && req.query.choice.trim() !== "" ? req.query.choice.trim().slice(0, 200) : undefined;
    const entry = registry.get(req.params.key);
    if (!entry) return res.status(404).json({ error: `The Chart Overlay "${req.params.key}" isn't registered, or its Plugin is switched off.` });
    if (!entry.definition.levels) return res.status(400).json({ error: `The Chart Overlay "${entry.key}" marks events: ask for /events.` });
    try {
      const levels = await actAsUser(currentUser(req).id, () => overlayLevels(entry.definition, choice === undefined ? { symbol } : { symbol, choice }));
      res.json(levels);
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      console.error("[chart-overlays]", entry.key, symbol, message);
      res.status(502).json({ error: message });
    }
  });

  return router;
}

/** Mounts the Chart Overlays API at /api/chart-overlays behind the X-Api-Key check. */
export function mountChartOverlayRoutes(app: Express, registry: ChartOverlayRegistry): void {
  app.use("/api/chart-overlays", requireApiKey, chartOverlaysRouter(registry));
}
