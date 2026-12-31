// Indicator templates (#208): a User's named sets of a chart's Indicators, kept here in
// terminal.db so every chart on every device they sign in to can apply them, and no other User
// sees them (ADR-0021). They go when the User is deleted (usersData.ts).
//
// A template holds the Indicators as a chart widget's state holds them (web/lib/chartState.ts's
// ChartIndicator): each copy's id, its registered Indicator's key, its parameters and its outputs'
// styles; and the share of the chart's height of each of their panes and of the price pane
// (`paneSizes`, by `price` or a copy's id). It is checked here as that state is read back, but
// refused rather than mended: a template is only ever saved from a chart. An Indicator that isn't
// registered, or whose Plugin is switched off, is kept: applying the template leaves it out and
// says so (routes/indicatorTemplates.ts answers why), and it is applied again once it is back.
// A copy calculated from another's output (#209) names that copy in its `source`, which must be
// another of the template's copies, along a chain of at most MAX_CHAIN_LENGTH, and never a cycle.
import type Database from "better-sqlite3";
import { MAX_CHAIN_LENGTH } from "./indicators/chain.js";
import { USER_ID_COLUMN_DDL } from "./users.js";

/** How one of a copy's outputs is drawn, where the User changed it from the Indicator's own. */
export interface TemplateStyle {
  color?: string;
  negativeColor?: string;
  width?: number;
}

/** One copy of an Indicator in a template, as a chart keeps it. */
export interface TemplateIndicator {
  id: string;
  indicator: string;
  params: Record<string, number>;
  styles: Record<string, TemplateStyle>;
  /** The copy, and which of its outputs, it is calculated from (#209), when not the price. */
  source?: { copy: string; output: string };
}

/** What a template holds. */
export interface TemplateContent {
  indicators: TemplateIndicator[];
  paneSizes: Record<string, number>;
}

export interface IndicatorTemplate extends TemplateContent {
  id: number;
  name: string;
  createdAt: string;
  updatedAt: string;
}

/** The most templates a User keeps, a name's longest length, and the most copies one holds (a chart's MAX_CHART_INDICATORS). */
export const TEMPLATES_PER_USER = 50;
export const TEMPLATE_NAME_MAX_LENGTH = 64;
export const TEMPLATE_INDICATORS_MAX = 50;
/** The most parameters and styled outputs one copy keeps. */
const KEYS_PER_COPY = 50;
const WIDTHS = [1, 2, 3, 4];

/** Why a change was refused: a name or content that isn't one, a name another of the User's
 * templates has, no template of the User's by that id, or one template too many. */
export type TemplateRefusal = "invalid" | "taken" | "missing" | "full";

export interface IndicatorTemplateStore {
  /** The User's templates, by name whatever its case. */
  list(userId: number): IndicatorTemplate[];
  get(userId: number, id: number): IndicatorTemplate | null;
  create(userId: number, name: unknown, content: unknown): IndicatorTemplate | TemplateRefusal;
  /** Renames a template, or replaces what it holds. */
  update(userId: number, id: number, change: { name?: unknown; content?: unknown }): IndicatorTemplate | TemplateRefusal;
  remove(userId: number, id: number): boolean;
}

export const INDICATOR_TEMPLATES_TABLE = "indicator_templates";

const isObject = (v: unknown): v is Record<string, unknown> => typeof v === "object" && v !== null && !Array.isArray(v);
const finite = (v: unknown): v is number => typeof v === "number" && Number.isFinite(v);
/** A copy's id, an Indicator's key, a pane's (chartState.ts's ID). */
const ID = /^[A-Za-z0-9:_-]{1,64}$/;
/** A parameter's or output's key (the registry's KEY, read loosely as the chart reads it). */
const KEY = /^[A-Za-z0-9_]{1,64}$/;
const COLOR = /^#[0-9a-f]{6}$/i;

/** A name as kept, trimmed, or null when it is empty or too long. */
function nameOf(value: unknown): string | null {
  if (typeof value !== "string") return null;
  const name = value.trim();
  return name.length > 0 && name.length <= TEMPLATE_NAME_MAX_LENGTH ? name : null;
}

function styleOf(raw: unknown): TemplateStyle | null {
  if (!isObject(raw)) return null;
  const { color, negativeColor, width, ...rest } = raw;
  if (Object.keys(rest).length > 0) return null;
  const style: TemplateStyle = {};
  if (color !== undefined) {
    if (typeof color !== "string" || !COLOR.test(color)) return null;
    style.color = color.toLowerCase();
  }
  if (negativeColor !== undefined) {
    if (typeof negativeColor !== "string" || !COLOR.test(negativeColor)) return null;
    style.negativeColor = negativeColor.toLowerCase();
  }
  if (width !== undefined) {
    if (!WIDTHS.includes(width as number)) return null;
    style.width = width as number;
  }
  return style;
}

function copyOf(raw: unknown): TemplateIndicator | null {
  if (!isObject(raw)) return null;
  const { id, indicator, params = {}, styles = {}, source, ...rest } = raw;
  if (Object.keys(rest).length > 0 || typeof id !== "string" || !ID.test(id) || typeof indicator !== "string" || !ID.test(indicator)) return null;
  if (!isObject(params) || !isObject(styles)) return null;
  const paramEntries = Object.entries(params);
  const styleEntries = Object.entries(styles);
  if (paramEntries.length > KEYS_PER_COPY || styleEntries.length > KEYS_PER_COPY) return null;
  const keptParams: Record<string, number> = {};
  for (const [key, value] of paramEntries) {
    if (!KEY.test(key) || !finite(value)) return null;
    keptParams[key] = value;
  }
  const keptStyles: Record<string, TemplateStyle> = {};
  for (const [key, value] of styleEntries) {
    const style = styleOf(value);
    if (!KEY.test(key) || style === null) return null;
    keptStyles[key] = style;
  }
  if (source === undefined) return { id, indicator, params: keptParams, styles: keptStyles };
  if (!isObject(source) || Object.keys(source).length !== 2 || typeof source.copy !== "string" || !ID.test(source.copy)) return null;
  if (typeof source.output !== "string" || !KEY.test(source.output)) return null;
  return { id, indicator, params: keptParams, styles: keptStyles, source: { copy: source.copy, output: source.output } };
}

/** Whether every copy's source (#209) is another of the copies, along a chain of at most
 * MAX_CHAIN_LENGTH copies that never comes back to one it passed. */
function sourcesHold(copies: readonly TemplateIndicator[]): boolean {
  const byId = new Map(copies.map((c) => [c.id, c]));
  return copies.every((copy) => {
    const seen = new Set([copy.id]);
    for (let at = copy.source; at; at = byId.get(at.copy)?.source) {
      if (!byId.has(at.copy) || seen.has(at.copy) || seen.size >= MAX_CHAIN_LENGTH) return false;
      seen.add(at.copy);
    }
    return true;
  });
}

/**
 * What a template holds, checked, or null when it isn't that: one to TEMPLATE_INDICATORS_MAX
 * copies, each id once, each source another of them (sourcesHold), and pane sizes above 0 for
 * the price pane or the copies' own.
 */
export function templateContentOf(raw: unknown): TemplateContent | null {
  if (!isObject(raw)) return null;
  const { indicators, paneSizes = {}, ...rest } = raw;
  if (Object.keys(rest).length > 0 || !Array.isArray(indicators) || indicators.length === 0 || indicators.length > TEMPLATE_INDICATORS_MAX) return null;
  const copies: TemplateIndicator[] = [];
  for (const item of indicators) {
    const copy = copyOf(item);
    if (copy === null || copies.some((c) => c.id === copy.id)) return null;
    copies.push(copy);
  }
  if (!sourcesHold(copies)) return null;
  if (!isObject(paneSizes)) return null;
  const sizes: Record<string, number> = {};
  for (const [pane, size] of Object.entries(paneSizes)) {
    if ((pane !== "price" && !copies.some((c) => c.id === pane)) || !finite(size) || size <= 0) return null;
    sizes[pane] = size;
  }
  return { indicators: copies, paneSizes: sizes };
}

const TABLE_SQL = `
CREATE TABLE IF NOT EXISTS ${INDICATOR_TEMPLATES_TABLE} (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  ${USER_ID_COLUMN_DDL},
  name TEXT NOT NULL,
  content TEXT NOT NULL,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS indicator_templates_by_user ON ${INDICATOR_TEMPLATES_TABLE} (user_id);
`;

/** Opens the templates kept in `db`, making their table on first use. */
export function openIndicatorTemplateStore(db: Database.Database, now: () => number = Date.now): IndicatorTemplateStore {
  db.exec(TABLE_SQL);
  const columns = "id, name, content, created_at, updated_at";
  const select = db.prepare(`SELECT ${columns} FROM ${INDICATOR_TEMPLATES_TABLE} WHERE user_id = ? ORDER BY lower(name), id`);
  const selectOne = db.prepare(`SELECT ${columns} FROM ${INDICATOR_TEMPLATES_TABLE} WHERE user_id = ? AND id = ?`);
  const count = db.prepare(`SELECT COUNT(*) AS n FROM ${INDICATOR_TEMPLATES_TABLE} WHERE user_id = ?`);
  const sameName = db.prepare(`SELECT id FROM ${INDICATOR_TEMPLATES_TABLE} WHERE user_id = ? AND lower(name) = lower(?) AND id IS NOT ?`);
  const insert = db.prepare(`INSERT INTO ${INDICATOR_TEMPLATES_TABLE} (user_id, name, content, created_at, updated_at) VALUES (?, ?, ?, ?, ?)`);
  const setName = db.prepare(`UPDATE ${INDICATOR_TEMPLATES_TABLE} SET name = ?, updated_at = ? WHERE user_id = ? AND id = ?`);
  const setContent = db.prepare(`UPDATE ${INDICATOR_TEMPLATES_TABLE} SET content = ?, updated_at = ? WHERE user_id = ? AND id = ?`);
  const del = db.prepare(`DELETE FROM ${INDICATOR_TEMPLATES_TABLE} WHERE user_id = ? AND id = ?`);

  type Row = { id: number; name: string; content: string; created_at: string; updated_at: string };
  const templateOf = (row: Row): IndicatorTemplate => ({
    id: row.id,
    name: row.name,
    ...(JSON.parse(row.content) as TemplateContent),
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  });
  const stamp = () => new Date(now()).toISOString();
  const get = (userId: number, id: number) => {
    const row = selectOne.get(userId, id) as Row | undefined;
    return row ? templateOf(row) : null;
  };

  return {
    list: (userId) => (select.all(userId) as Row[]).map(templateOf),
    get,
    create: db.transaction((userId: number, rawName: unknown, rawContent: unknown): IndicatorTemplate | TemplateRefusal => {
      const name = nameOf(rawName);
      const content = templateContentOf(rawContent);
      if (name === null || content === null) return "invalid";
      if (sameName.get(userId, name, null)) return "taken";
      if ((count.get(userId) as { n: number }).n >= TEMPLATES_PER_USER) return "full";
      const at = stamp();
      const { lastInsertRowid } = insert.run(userId, name, JSON.stringify(content), at, at);
      return get(userId, Number(lastInsertRowid))!;
    }),
    update: db.transaction((userId: number, id: number, change: { name?: unknown; content?: unknown }): IndicatorTemplate | TemplateRefusal => {
      if (!get(userId, id)) return "missing";
      const name = change.name === undefined ? undefined : nameOf(change.name);
      const content = change.content === undefined ? undefined : templateContentOf(change.content);
      if (name === null || content === null) return "invalid";
      if (name !== undefined && sameName.get(userId, name, id)) return "taken";
      if (name !== undefined) setName.run(name, stamp(), userId, id);
      if (content !== undefined) setContent.run(JSON.stringify(content), stamp(), userId, id);
      return get(userId, id)!;
    }),
    remove: (userId, id) => del.run(userId, id).changes > 0,
  };
}
