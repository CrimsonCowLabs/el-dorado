/**
 * The server's Chart Overlays API (#164, ADR-0028). Every Chart Overlay the chart can mark is
 * registered on the server, the core's own (earnings, insider and Congress trades) and each
 * switched-on Plugin's: the chart lists them, and asks for a symbol's events from each one it has
 * turned on, or its levels from one that draws levels (#192), such as the Options Levels.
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
  /** `#rrggbb`: its markers' colour, and its levels' unless they name their own. */
  color: string;
  /** Whether it marks events at their bars or draws price levels across the pane (#192). */
  kind: "events" | "levels";
  /** A levels Overlay's parts, each switched on and off per chart. */
  parts?: Array<{ id: string; name: string }>;
  /** The name of a levels Overlay's one setting, picked from its answer's `choices`: "Expiry". */
  choiceName?: string;
};

/** A levels Overlay's answer for a symbol, as the server checked it (#192). */
export type ChartOverlayLevels = {
  /** Each a line at its price. */
  lines: Array<{ part: string; price: number; title: string; color?: string }>;
  /** Each a band `halfWidth` above and below the last close. */
  bands: Array<{ part: string; halfWidth: number; title: string; color?: string }>;
  /**
   * Each a histogram out from the right edge (#194), such as open interest by strike: a row at each
   * price with a value per series (calls and puts), null where it isn't known.
   */
  histograms: Array<{ part: string; title: string; series: Array<{ name: string; color: string }>; rows: Array<{ price: number; values: Array<number | null> }> }>;
  /** Past days (#195), each a step line of a price per trading day (YYYY-MM-DD), in day order, a day without one a gap. */
  history: Array<{ part: string; color?: string; points: Array<{ date: string; price: number }> }>;
  /** The values its setting can take for this symbol, and the one answered for. */
  choices: string[];
  choice?: string;
  /** Where they came from, as an option chain names its source (`plugin:<id>`, `nasdaq`, `yahoo`), and whether it lags. */
  source?: string;
  delayed?: boolean;
  /** Notes, such as why a part has nothing to draw: each shown while its part, or any of its parts (#193), is on, or always with none. */
  notes: Array<{ part?: string | string[]; text: string }>;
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

/** One levels Chart Overlay's levels for `symbol`, at the value picked for its setting. */
export async function fetchOverlayLevels(key: string, symbol: string, choice?: string): Promise<ChartOverlayLevels> {
  const query = new URLSearchParams({ symbol, ...(choice !== undefined && { choice }) });
  const body = (await json(await fetch(`/api/chart-overlays/${encodeURIComponent(key)}/levels?${query}`))) as Partial<ChartOverlayLevels>;
  if (!Array.isArray(body?.lines)) throw new Error("The server gave no levels.");
  return { bands: [], histograms: [], history: [], choices: [], notes: [], ...body } as ChartOverlayLevels;
}
