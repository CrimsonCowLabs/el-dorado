import type { Express, Router } from "express";
import { PLUGIN_ROUTE_PREFIX } from "@crimsoncowlabs/el-dorado-plugin-api";
import { requireApiKey } from "../auth.js";

/**
 * Mounts every loaded plugin's router at /api/plugins/<id>, behind the same requireApiKey as
 * the core's other non-public routes (ADR-0008: the browser only reaches plugin routes
 * through the web app's key-attaching proxy). With no plugin routers, nothing is mounted, so
 * an app with no plugins configured routes exactly as it did before plugins existed.
 */
export function mountPluginRoutes(app: Express, router: Router | null): void {
  if (!router) return;
  app.use(PLUGIN_ROUTE_PREFIX, requireApiKey, router);
}
