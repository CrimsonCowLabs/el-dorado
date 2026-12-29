// The Chart Overlay registry (Plugin API 2.12.0, #164, ADR-0028). Every Chart Overlay the chart can
// mark is registered here, the core's own (builtins.ts) and each Plugin's (`registerChartOverlay`,
// through plugins/loader.ts) alike, after the same check. routes/chartOverlays.ts asks one for a
// symbol's events, which are checked here before the chart sees them.
//
// A core Chart Overlay is known by its own id ("earnings"); a Plugin's by "<plugin id>:<id>", so
// the two can never clash. A Plugin's is listed and asked only while its Plugin is switched on.
import type { ChartOverlayDefinition, ChartOverlayEvent, ChartOverlayRequest } from "@crimsoncowlabs/el-dorado-plugin-api";

/** The most events one answer may have. */
export const MAX_OVERLAY_EVENTS = 1000;
/** The longest title or detail line, in characters; a longer one is cut. */
export const MAX_OVERLAY_TEXT = 200;
/** The most detail lines an event keeps. */
export const MAX_OVERLAY_DETAILS = 10;

const ID = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;
const COLOR = /^#[0-9a-f]{6}$/i;
const DATE = /^(\d{4})-(\d{2})-(\d{2})$/;

const isObject = (v: unknown): v is Record<string, unknown> => typeof v === "object" && v !== null && !Array.isArray(v);
const text = (v: unknown): v is string => typeof v === "string" && v.trim() !== "";
/** One or two characters (code points), not blank. */
const shortLabel = (v: unknown): v is string => text(v) && [...v].length <= 2;

/** Whether `v` is a real calendar day written YYYY-MM-DD. */
function isDay(v: unknown): v is string {
  if (typeof v !== "string") return false;
  const m = DATE.exec(v);
  if (!m) return false;
  const d = new Date(Date.UTC(Number(m[1]), Number(m[2]) - 1, Number(m[3])));
  return d.toISOString().slice(0, 10) === v;
}

/** At most MAX_OVERLAY_TEXT characters, counted as code points, so an emoji is never split. */
const cut = (s: string) => {
  const chars = [...s];
  return chars.length > MAX_OVERLAY_TEXT ? chars.slice(0, MAX_OVERLAY_TEXT).join("") : s;
};

/**
 * A Chart Overlay definition checked and copied, or a throw saying what is wrong with it: what
 * `registerChartOverlay` does before anything lands, so a bad one fails only its Plugin.
 */
export function defineChartOverlay(given: ChartOverlayDefinition): ChartOverlayDefinition {
  // Typed for its callers; checked as whatever a Plugin really passed.
  const raw: unknown = given;
  if (!isObject(raw)) throw new Error("a Chart Overlay must be an object");
  const { id, name, description, label, color, events } = raw;
  if (typeof id !== "string" || !ID.test(id)) throw new Error(`a Chart Overlay's id must be lower-case letters, digits and dashes (got ${JSON.stringify(id)})`);
  const where = `the Chart Overlay "${id}"`;
  if (!text(name)) throw new Error(`${where} needs a name`);
  if (description !== undefined && typeof description !== "string") throw new Error(`${where}'s description must be text`);
  if (!shortLabel(label)) throw new Error(`${where}'s label must be one or two characters`);
  if (typeof color !== "string" || !COLOR.test(color)) throw new Error(`${where}'s color must be #rrggbb`);
  if (typeof events !== "function") throw new Error(`${where}'s events must be a function ({ symbol }) => events`);
  return {
    id,
    name: name as string,
    ...(typeof description === "string" && description !== "" && { description }),
    label: label as string,
    color: color.toLowerCase(),
    // Bound, so a class instance's method keeps its `this`, as a Market Data Source's does.
    events: (events as ChartOverlayDefinition["events"]).bind(raw),
  };
}

/** An event as the chart is sent it: checked, its details always a list. */
export type CheckedOverlayEvent = Omit<ChartOverlayEvent, "details"> & { details: string[] };

function checkEvent(raw: unknown): CheckedOverlayEvent {
  if (!isObject(raw)) throw new Error("each event must be an object");
  const { date, time, title, details, label, color } = raw;
  const hasDate = date !== undefined;
  const hasTime = time !== undefined;
  if (hasDate === hasTime || (hasDate && !isDay(date)) || (hasTime && !(typeof time === "number" && Number.isFinite(time)))) {
    throw new Error("each event needs exactly one of date (YYYY-MM-DD) and time (UTC epoch seconds)");
  }
  if (!text(title)) throw new Error("each event needs a title");
  if (details !== undefined && !(Array.isArray(details) && details.every((d) => typeof d === "string"))) {
    throw new Error("an event's details must be a list of text");
  }
  if (label !== undefined && !shortLabel(label)) throw new Error("an event's label must be one or two characters");
  if (color !== undefined && (typeof color !== "string" || !COLOR.test(color))) throw new Error("an event's color must be #rrggbb");
  return {
    ...(hasDate ? { date: date as string } : { time: time as number }),
    title: cut(title),
    details: ((details as string[] | undefined) ?? []).slice(0, MAX_OVERLAY_DETAILS).map(cut),
    ...(typeof label === "string" && { label }),
    ...(typeof color === "string" && { color: color.toLowerCase() }),
  };
}

/**
 * One Chart Overlay's events for a symbol, its answer checked. Anything but a list of at most
 * MAX_OVERLAY_EVENTS events, each the shape, throws, saying what was wrong, as does a throw.
 */
export async function overlayEvents(definition: ChartOverlayDefinition, request: ChartOverlayRequest): Promise<CheckedOverlayEvent[]> {
  let answer: unknown;
  try {
    answer = await definition.events(request);
  } catch (err) {
    throw new Error(`its events failed: ${err instanceof Error ? err.message : String(err)}`);
  }
  if (!Array.isArray(answer)) throw new Error("its events must answer a list of events");
  if (answer.length > MAX_OVERLAY_EVENTS) throw new Error(`its events must answer at most ${MAX_OVERLAY_EVENTS} events`);
  return answer.map(checkEvent);
}

/** A registered Chart Overlay. */
export interface RegisteredChartOverlay {
  /** What the core knows it by: its id for the core's own, `<plugin id>:<id>` for a Plugin's. */
  key: string;
  /** The Plugin that registered it; none for the core's own. */
  pluginId?: string;
  /** Whether it can be listed and asked right now: its Plugin is switched on. */
  enabled: () => boolean;
  definition: ChartOverlayDefinition;
}

export interface ChartOverlayRegistry {
  /** Adds a checked Chart Overlay (defineChartOverlay). A key already taken throws. */
  register(entry: RegisteredChartOverlay): void;
  /** Every Chart Overlay that can be used right now, the core's first, in registration order. */
  list(): RegisteredChartOverlay[];
  /** One by key, while it can be used. */
  get(key: string): RegisteredChartOverlay | undefined;
}

export function createChartOverlayRegistry(): ChartOverlayRegistry {
  const entries = new Map<string, RegisteredChartOverlay>();
  return {
    register(entry) {
      if (entries.has(entry.key)) throw new Error(`the Chart Overlay "${entry.key}" is already registered`);
      entries.set(entry.key, entry);
    },
    list: () => [...entries.values()].filter((e) => e.enabled()),
    get(key) {
      const entry = entries.get(key);
      return entry?.enabled() ? entry : undefined;
    },
  };
}

/** The key a Plugin's Chart Overlay is known by. */
export function pluginChartOverlayKey(pluginId: string, id: string): string {
  return `${pluginId}:${id}`;
}
