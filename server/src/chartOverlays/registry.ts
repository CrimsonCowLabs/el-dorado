// The Chart Overlay registry (Plugin API 2.12.0, #164, ADR-0028). Every Chart Overlay the chart can
// mark is registered here, the core's own (builtins.ts) and each Plugin's (`registerChartOverlay`,
// through plugins/loader.ts) alike, after the same check. routes/chartOverlays.ts asks one for a
// symbol's events, which are checked here before the chart sees them.
//
// A core Chart Overlay is known by its own id ("earnings"); a Plugin's by "<plugin id>:<id>", so
// the two can never clash. A Plugin's is listed and asked only while its Plugin is switched on.
//
// A Chart Overlay marks events (`events`) or draws price levels (`levels`, #192), never both: the
// core's Options Levels draw levels, in parts the User switches on and off.
import type {
  ChartOverlayDefinition,
  ChartOverlayEvent,
  ChartOverlayLevelsRequest,
  ChartOverlayPart,
  ChartOverlayRequest,
} from "@crimsoncowlabs/el-dorado-plugin-api";

/** The most events one answer may have. */
export const MAX_OVERLAY_EVENTS = 1000;
/** The longest title or detail line, in characters; a longer one is cut. */
export const MAX_OVERLAY_TEXT = 200;
/** The most detail lines an event keeps. */
export const MAX_OVERLAY_DETAILS = 10;
/** The most parts a levels Overlay declares, and lines, bands, choices and notes one answer may have. */
export const MAX_OVERLAY_PARTS = 20;
export const MAX_OVERLAY_LINES = 100;
export const MAX_OVERLAY_BANDS = 20;
/** The most histograms one answer may have (#194), the most series each, and the most rows. */
export const MAX_OVERLAY_HISTOGRAMS = 5;
export const MAX_OVERLAY_HISTOGRAM_SERIES = 4;
export const MAX_OVERLAY_HISTOGRAM_ROWS = 1000;
/** The most history lines one answer may have (#195), and the most days each. */
export const MAX_OVERLAY_HISTORY_LINES = 20;
export const MAX_OVERLAY_HISTORY_POINTS = 1000;
export const MAX_OVERLAY_CHOICES = 200;
export const MAX_OVERLAY_NOTES = 10;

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
  const { id, name, description, label, color, events, levels, parts, choiceName } = raw;
  if (typeof id !== "string" || !ID.test(id)) throw new Error(`a Chart Overlay's id must be lower-case letters, digits and dashes (got ${JSON.stringify(id)})`);
  const where = `the Chart Overlay "${id}"`;
  if (!text(name)) throw new Error(`${where} needs a name`);
  if (description !== undefined && typeof description !== "string") throw new Error(`${where}'s description must be text`);
  if (!shortLabel(label)) throw new Error(`${where}'s label must be one or two characters`);
  if (typeof color !== "string" || !COLOR.test(color)) throw new Error(`${where}'s color must be #rrggbb`);
  const common = {
    id,
    name: name as string,
    ...(typeof description === "string" && description !== "" && { description }),
    label: label as string,
    color: color.toLowerCase(),
  };
  if (levels === undefined) {
    if (typeof events !== "function") throw new Error(`${where}'s events must be a function ({ symbol }) => events`);
    if (parts !== undefined || choiceName !== undefined) throw new Error(`${where} has parts or a choiceName, which only a Chart Overlay with levels can have`);
    // Bound, so a class instance's method keeps its `this`, as a Market Data Source's does.
    return { ...common, events: (events as NonNullable<ChartOverlayDefinition["events"]>).bind(raw) };
  }
  if (events !== undefined) throw new Error(`${where} has both events and levels; a Chart Overlay has one of them`);
  if (typeof levels !== "function") throw new Error(`${where}'s levels must be a function ({ symbol, choice }) => levels`);
  if (!Array.isArray(parts) || parts.length === 0 || parts.length > MAX_OVERLAY_PARTS) {
    throw new Error(`${where} needs its parts: a list of 1 to ${MAX_OVERLAY_PARTS} { id, name }`);
  }
  const checkedParts: ChartOverlayPart[] = parts.map((part: unknown) => {
    if (!isObject(part) || typeof part.id !== "string" || !ID.test(part.id) || !text(part.name)) {
      throw new Error(`${where}'s parts must each be { id, name }, the id lower-case letters, digits and dashes`);
    }
    return { id: part.id, name: cut(part.name) };
  });
  if (new Set(checkedParts.map((p) => p.id)).size !== checkedParts.length) throw new Error(`${where}'s parts must each have their own id`);
  if (choiceName !== undefined && !text(choiceName)) throw new Error(`${where}'s choiceName must be text`);
  return {
    ...common,
    levels: (levels as NonNullable<ChartOverlayDefinition["levels"]>).bind(raw),
    parts: checkedParts,
    ...(typeof choiceName === "string" && { choiceName }),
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
  if (!definition.events) throw new Error("it draws levels, not events");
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

/** A Chart Overlay's levels as the chart is sent them: checked, every list there. */
export type CheckedOverlayLevels = {
  lines: Array<{ part: string; price: number; title: string; color?: string }>;
  bands: Array<{ part: string; halfWidth: number; title: string; color?: string }>;
  histograms: Array<{ part: string; title: string; series: Array<{ name: string; color: string }>; rows: Array<{ price: number; values: Array<number | null> }> }>;
  /** Past days as step lines (#195), each line's points in day order. */
  history: Array<{ part: string; color?: string; points: Array<{ date: string; price: number }> }>;
  choices: string[];
  choice?: string;
  source?: string;
  delayed?: boolean;
  notes: Array<{ part?: string | string[]; text: string }>;
};

const listOf = (v: unknown, what: string, max: number): unknown[] => {
  if (v === undefined) return [];
  if (!Array.isArray(v)) throw new Error(`its ${what} must be a list`);
  if (v.length > max) throw new Error(`its levels must answer at most ${max} ${what}`);
  return v;
};

/**
 * One Chart Overlay's levels for a symbol, its answer checked: each line, band and histogram of a
 * part the Overlay declared, at a finite price (a band's half-width positive, a histogram's values
 * zero or more or null), with a title, and each history line's days (#195). Anything else throws, saying what was wrong, as does a throw.
 */
export async function overlayLevels(definition: ChartOverlayDefinition, request: ChartOverlayLevelsRequest): Promise<CheckedOverlayLevels> {
  if (!definition.levels) throw new Error("it marks events, not levels");
  let answer: unknown;
  try {
    answer = await definition.levels(request);
  } catch (err) {
    throw new Error(`its levels failed: ${err instanceof Error ? err.message : String(err)}`);
  }
  if (!isObject(answer)) throw new Error("its levels must answer { lines, bands }");
  const parts = new Set((definition.parts ?? []).map((p) => p.id));
  const partOf = (v: unknown) => {
    if (typeof v !== "string" || !parts.has(v)) throw new Error(`each line, band, histogram, history line and note must name one of its parts (got ${JSON.stringify(v)})`);
    return v;
  };
  const colorOf = (v: unknown) => {
    if (v === undefined) return {};
    if (typeof v !== "string" || !COLOR.test(v)) throw new Error("a line's, band's or history line's color must be #rrggbb");
    return { color: v.toLowerCase() };
  };
  const titleOf = (v: unknown) => {
    if (!text(v)) throw new Error("each line, band and histogram needs a title");
    return cut(v);
  };
  if (answer.lines === undefined) throw new Error("its levels must answer a list of lines");
  const lines = listOf(answer.lines, "lines", MAX_OVERLAY_LINES).map((raw) => {
    if (!isObject(raw) || typeof raw.price !== "number" || !Number.isFinite(raw.price)) throw new Error("each line needs a price");
    return { part: partOf(raw.part), price: raw.price, title: titleOf(raw.title), ...colorOf(raw.color) };
  });
  const bands = listOf(answer.bands, "bands", MAX_OVERLAY_BANDS).map((raw) => {
    if (!isObject(raw) || typeof raw.halfWidth !== "number" || !Number.isFinite(raw.halfWidth) || raw.halfWidth <= 0) {
      throw new Error("each band needs a positive halfWidth");
    }
    return { part: partOf(raw.part), halfWidth: raw.halfWidth, title: titleOf(raw.title), ...colorOf(raw.color) };
  });
  // A histogram's rows each have a value per series, zero or more or null where it isn't known (#194).
  const histograms = listOf(answer.histograms, "histograms", MAX_OVERLAY_HISTOGRAMS).map((raw) => {
    if (!isObject(raw)) throw new Error("its histograms must each be { part, title, series, rows }");
    const part = partOf(raw.part);
    const title = titleOf(raw.title);
    if (!Array.isArray(raw.series) || raw.series.length === 0 || raw.series.length > MAX_OVERLAY_HISTOGRAM_SERIES) {
      throw new Error(`a histogram needs 1 to ${MAX_OVERLAY_HISTOGRAM_SERIES} series`);
    }
    const series = raw.series.map((s: unknown) => {
      if (!isObject(s) || !text(s.name) || typeof s.color !== "string" || !COLOR.test(s.color)) {
        throw new Error("a histogram's series must each be { name, color }, the color #rrggbb");
      }
      return { name: cut(s.name), color: s.color.toLowerCase() };
    });
    if (new Set(series.map((s) => s.name)).size !== series.length) throw new Error("a histogram's series must each have their own name");
    const prices = new Set<number>();
    const rows = listOf(raw.rows, "rows", MAX_OVERLAY_HISTOGRAM_ROWS).map((r) => {
      if (!isObject(r) || typeof r.price !== "number" || !Number.isFinite(r.price) || !Array.isArray(r.values)) {
        throw new Error("a histogram's rows must each be { price, values }");
      }
      if (r.values.length !== series.length) throw new Error("a histogram's rows must each have a value per series");
      const values = r.values.map((v: unknown) => {
        if (v === null) return null;
        if (typeof v !== "number" || !Number.isFinite(v) || v < 0) throw new Error("a histogram's values must be zero or more, or null where not known");
        return v;
      });
      if (prices.has(r.price)) throw new Error("a histogram's rows must each have their own price");
      prices.add(r.price);
      return { price: r.price, values };
    });
    return { part, title, series, rows };
  });
  // A history line's points are each a day once, at a finite price (#195); sent in day order.
  const history = listOf(answer.history, "history lines", MAX_OVERLAY_HISTORY_LINES).map((raw) => {
    if (!isObject(raw)) throw new Error("its history lines must each be { part, points }");
    const part = partOf(raw.part);
    const days = new Set<string>();
    const points = listOf(raw.points, "points", MAX_OVERLAY_HISTORY_POINTS).map((p) => {
      if (!isObject(p) || !isDay(p.date) || typeof p.price !== "number" || !Number.isFinite(p.price)) {
        throw new Error("a history line's points must each be { date: YYYY-MM-DD, price }");
      }
      if (days.has(p.date)) throw new Error("a history line's points must each have their own day");
      days.add(p.date);
      return { date: p.date, price: p.price };
    });
    points.sort((a, b) => (a.date < b.date ? -1 : 1));
    return { part, ...colorOf(raw.color), points };
  });
  const choices = listOf(answer.choices, "choices", MAX_OVERLAY_CHOICES).map((c) => {
    if (!text(c)) throw new Error("its choices must be text");
    return cut(c);
  });
  const { choice, source, delayed } = answer;
  if (choice !== undefined && !text(choice)) throw new Error("its choice must be text");
  if (source !== undefined && !text(source)) throw new Error("its source must be text");
  if (delayed !== undefined && typeof delayed !== "boolean") throw new Error("its delayed must be true or false");
  // A note may name several parts (#193), each once, and shows while any of them is on.
  const notePart = (v: unknown) => {
    if (!Array.isArray(v)) return partOf(v);
    if (v.length === 0) throw new Error("a note's list of parts must name at least one");
    return [...new Set(v.map(partOf))];
  };
  const notes = listOf(answer.notes, "notes", MAX_OVERLAY_NOTES).map((n) => {
    if (!isObject(n) || !text(n.text)) throw new Error("its notes must each be { part?, text }");
    return { ...(n.part !== undefined && { part: notePart(n.part) }), text: cut(n.text) };
  });
  return {
    lines,
    bands,
    histograms,
    history,
    choices,
    ...(typeof choice === "string" && { choice: cut(choice) }),
    ...(typeof source === "string" && { source: cut(source) }),
    ...(typeof delayed === "boolean" && { delayed }),
    notes,
  };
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
