// The Chart Overlays HTTP API (#164, ADR-0028), behind the X-Api-Key check. The chart lists the
// Chart Overlays it can turn on, the core's and each switched-on Plugin's, and asks for a symbol's
// events from each one it has on.
//
//   GET /api/chart-overlays                         -> { overlays: [...] } every one usable now, without its code
//   GET /api/chart-overlays/:key/events?symbol=AAPL -> { events: [...] } checked (chartOverlays/registry.ts)
//       404 for one that isn't registered or whose Plugin is switched off; 502 with its `error` for
//       one whose events failed or weren't the shape.
import { Router, type Express } from "express";
import { currentUser, requireApiKey } from "../auth.js";
import { overlayEvents, type ChartOverlayRegistry, type RegisteredChartOverlay } from "../chartOverlays/registry.js";
import { actAsUser } from "../plugins/actingUser.js";

/** A Chart Overlay as the chart's menu lists it: its definition without its code. */
export function describeChartOverlay({ key, pluginId, definition }: RegisteredChartOverlay) {
  return {
    key,
    ...(pluginId !== undefined && { pluginId }),
    name: definition.name,
    ...(definition.description !== undefined && { description: definition.description }),
    label: definition.label,
    color: definition.color,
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

  return router;
}

/** Mounts the Chart Overlays API at /api/chart-overlays behind the X-Api-Key check. */
export function mountChartOverlayRoutes(app: Express, registry: ChartOverlayRegistry): void {
  app.use("/api/chart-overlays", requireApiKey, chartOverlaysRouter(registry));
}
