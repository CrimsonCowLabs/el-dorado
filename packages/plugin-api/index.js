// @ts-check
// The OpenTerminal Plugin API (ADR-0008). This file is the runtime half: the types a plugin
// builds against are in index.d.ts. Plain JavaScript with hand-written types, so the core
// server, the Next.js web app and plugins can all import it with no build step.
//
// Contains no licensing code, by design (ADR-0008).

/**
 * The Plugin API version this package describes and the core implements. Bump the major
 * for any breaking change to the surface in index.d.ts; the core refuses plugins that
 * declare a different major (see loader.js).
 */
export const PLUGIN_API_VERSION = "1.0.0";

/** The major part of PLUGIN_API_VERSION, which is what a plugin declares and is checked against. */
export const PLUGIN_API_MAJOR = Number(PLUGIN_API_VERSION.split(".")[0]);

/** Every plugin's router is mounted at `${PLUGIN_ROUTE_PREFIX}/<plugin id>` on the API server. */
export const PLUGIN_ROUTE_PREFIX = "/api/plugins";
