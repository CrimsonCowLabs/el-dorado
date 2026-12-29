/**
 * The server's Chart Overlays API (#164, ADR-0028). Every Chart Overlay the chart can mark is
 * registered on the server, the core's own (earnings, insider and Congress trades) and each
 * switched-on Plugin's: the chart lists them, and asks for a symbol's events from each one it has
 * turned on.
 */

/** A registered Chart Overlay, as GET /api/chart-overlays lists it: everything but its code. */
export type ChartOverlayInfo = {
  /** "earnings" for the core's own, "<plugin id>:<id>" for a Plugin's. */
  key: string;
  pluginId?: string;
  name: string;
  description?: string;
  /** One or two characters drawn in its markers. */
  label: string;
  /** `#rrggbb`: its markers' colour. */
  color: string;
};

/** One event, as the server checked it: exactly one of `date` (YYYY-MM-DD) and `time` (UTC epoch
 * seconds), a title, detail lines, and its own label and colour where it has them. */
export type ChartOverlayEvent = {
  date?: string;
  time?: number;
  title: string;
  details: string[];
  label?: string;
  color?: string;
};

async function json(res: Response): Promise<unknown> {
  if (!res.ok) {
    const body = (await res.json().catch(() => ({}))) as { error?: string };
    throw new Error(body.error ?? `HTTP ${res.status}`);
  }
  return res.json();
}

/** Every Chart Overlay usable now: a Plugin's only while it is switched on. */
export async function fetchChartOverlays(): Promise<ChartOverlayInfo[]> {
  const body = (await json(await fetch("/api/chart-overlays"))) as { overlays?: unknown };
  if (!Array.isArray(body?.overlays)) throw new Error("The server listed no Chart Overlays.");
  return body.overlays as ChartOverlayInfo[];
}

/** One Chart Overlay's events for `symbol`. */
export async function fetchOverlayEvents(key: string, symbol: string): Promise<ChartOverlayEvent[]> {
  const path = `/api/chart-overlays/${encodeURIComponent(key)}/events?symbol=${encodeURIComponent(symbol)}`;
  const body = (await json(await fetch(path))) as { events?: unknown };
  if (!Array.isArray(body?.events)) throw new Error("The server gave no events.");
  return body.events as ChartOverlayEvent[];
}
