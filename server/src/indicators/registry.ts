// The Indicator registry (Plugin API 2.12.0, #162, ADR-0028). Every Indicator the chart can show
// is registered here, the core's own (builtins.ts) and each Plugin's (`registerIndicator`, through
// plugins/loader.ts) alike, after the same check. The server calculates them all here, for the
// chart (routes/indicators.ts posts its bars) and for its own use (forSymbol.ts), so both see the
// same values.
//
// A core Indicator is known by its own id ("sma"); a Plugin's by "<plugin id>:<id>", so the two
// can never clash. A Plugin's is listed and calculated only while its Plugin is switched on.
import {
  INDICATOR_OUTPUT_KINDS,
  INDICATOR_PARAMETER_TYPES,
  INDICATOR_PLACEMENTS,
  type IndicatorBar,
  type IndicatorDefinition,
  type IndicatorFill,
  type IndicatorOutput,
  type IndicatorParameter,
  type IndicatorValues,
} from "@crimsoncowlabs/el-dorado-plugin-api";

/** The most warmup bars the chart is served before its first drawn bar (priceHistory.ts's
 * MAX_WARMUP_BARS): a longer lookback is served this many. */
export const MAX_LOOKBACK_BARS = 200;

/** The most bars past the last bar an Indicator's values may reach (`ahead`, #163). */
export const MAX_AHEAD_BARS = 500;

const ID = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;
const KEY = /^[a-z][a-z0-9_]*$/;
const COLOR = /^#[0-9a-f]{6}$/i;

const isObject = (v: unknown): v is Record<string, unknown> => typeof v === "object" && v !== null && !Array.isArray(v);
const text = (v: unknown): v is string => typeof v === "string" && v.trim() !== "";
const finite = (v: unknown): v is number => typeof v === "number" && Number.isFinite(v);

function checkParameter(raw: unknown, seen: Set<string>): IndicatorParameter {
  if (!isObject(raw)) throw new Error("each parameter must be an object");
  const { key, label, type, default: def, min, max, step, lessThan } = raw;
  if (typeof key !== "string" || !KEY.test(key)) throw new Error(`a parameter's key must be lower-case letters, digits and underscores, starting with a letter (got ${JSON.stringify(key)})`);
  if (seen.has(key)) throw new Error(`the parameter "${key}" is declared twice`);
  seen.add(key);
  if (!text(label)) throw new Error(`the parameter "${key}" needs a label`);
  if (!(INDICATOR_PARAMETER_TYPES as readonly unknown[]).includes(type)) {
    throw new Error(`the parameter "${key}"'s type must be one of ${INDICATOR_PARAMETER_TYPES.join(", ")}`);
  }
  const whole = type === "integer";
  for (const [name, value] of [["default", def], ["min", min], ["max", max]] as const) {
    if (value === undefined && name !== "default") continue;
    if (!finite(value) || (whole && !Number.isInteger(value))) {
      throw new Error(`the parameter "${key}"'s ${name} must be a ${whole ? "whole" : "finite"} number`);
    }
  }
  if (step !== undefined && !(finite(step) && step > 0)) throw new Error(`the parameter "${key}"'s step must be a number above 0`);
  if (lessThan !== undefined && typeof lessThan !== "string") throw new Error(`the parameter "${key}"'s lessThan must be the key of another of its parameters`);
  if ((finite(min) && (def as number) < min) || (finite(max) && (def as number) > max)) {
    throw new Error(`the parameter "${key}"'s default must be within its min and max`);
  }
  return {
    key,
    label: label as string,
    type: type as IndicatorParameter["type"],
    default: def as number,
    ...(finite(min) && { min }),
    ...(finite(max) && { max }),
    ...(finite(step) && { step }),
    ...(typeof lessThan === "string" && { lessThan }),
  };
}

/** Each parameter's `lessThan` (#174) names another of the parameters, and its default keeps to it. */
function checkLessThan(parameters: readonly IndicatorParameter[]): void {
  for (const p of parameters) {
    if (p.lessThan === undefined) continue;
    const other = parameters.find((o) => o.key === p.lessThan && o.key !== p.key);
    if (!other) throw new Error(`the parameter "${p.key}"'s lessThan must be the key of another of its parameters`);
    if (!(p.default < other.default)) throw new Error(`the parameter "${p.key}"'s default must be less than "${other.key}"'s`);
  }
}

function checkOutput(raw: unknown, seen: Set<string>): IndicatorOutput {
  if (!isObject(raw)) throw new Error("each output must be an object");
  const { key, label, kind, color, negativeColor } = raw;
  if (typeof key !== "string" || !KEY.test(key)) throw new Error(`an output's key must be lower-case letters, digits and underscores, starting with a letter (got ${JSON.stringify(key)})`);
  if (seen.has(key)) throw new Error(`the output "${key}" is declared twice`);
  seen.add(key);
  if (!text(label)) throw new Error(`the output "${key}" needs a label`);
  if (kind !== undefined && !(INDICATOR_OUTPUT_KINDS as readonly unknown[]).includes(kind)) {
    throw new Error(`the output "${key}"'s kind must be one of ${INDICATOR_OUTPUT_KINDS.join(", ")}`);
  }
  if (typeof color !== "string" || !COLOR.test(color)) throw new Error(`the output "${key}"'s color must be #rrggbb`);
  if (negativeColor !== undefined && (typeof negativeColor !== "string" || !COLOR.test(negativeColor))) {
    throw new Error(`the output "${key}"'s negativeColor must be #rrggbb`);
  }
  return {
    key,
    label: label as string,
    kind: (kind ?? "line") as IndicatorOutput["kind"],
    color: color.toLowerCase(),
    ...(typeof negativeColor === "string" && { negativeColor: negativeColor.toLowerCase() }),
  };
}

function checkFill(raw: unknown, seen: Set<string>, lines: ReadonlySet<string>): IndicatorFill {
  if (!isObject(raw)) throw new Error("each fill must be an object");
  const { key, label, from, to, color, negativeColor } = raw;
  if (typeof key !== "string" || !KEY.test(key)) throw new Error(`a fill's key must be lower-case letters, digits and underscores, starting with a letter (got ${JSON.stringify(key)})`);
  if (seen.has(key)) throw new Error(`the fill "${key}" is declared twice`);
  seen.add(key);
  if (!text(label)) throw new Error(`the fill "${key}" needs a label`);
  for (const [name, value] of [["from", from], ["to", to]] as const) {
    if (typeof value !== "string" || !lines.has(value)) throw new Error(`the fill "${key}"'s ${name} must be the key of one of its line or dots outputs`);
  }
  if (from === to) throw new Error(`the fill "${key}" must be between two different outputs`);
  if (typeof color !== "string" || !COLOR.test(color)) throw new Error(`the fill "${key}"'s color must be #rrggbb`);
  if (negativeColor !== undefined && (typeof negativeColor !== "string" || !COLOR.test(negativeColor))) {
    throw new Error(`the fill "${key}"'s negativeColor must be #rrggbb`);
  }
  return {
    key,
    label: label as string,
    from: from as string,
    to: to as string,
    color: color.toLowerCase(),
    ...(typeof negativeColor === "string" && { negativeColor: negativeColor.toLowerCase() }),
  };
}

/**
 * An Indicator definition checked and copied, or a throw saying what is wrong with it: what
 * `registerIndicator` does before anything lands, so a bad one fails only its Plugin.
 */
export function defineIndicator(given: IndicatorDefinition): IndicatorDefinition {
  // Typed for its callers; checked as whatever a Plugin really passed.
  const raw: unknown = given;
  if (!isObject(raw)) throw new Error("an Indicator must be an object");
  const { id, name, shortName, description, placement, parameters, outputs, fills, lookback, ahead, calculate } = raw;
  if (typeof id !== "string" || !ID.test(id)) throw new Error(`an Indicator's id must be lower-case letters, digits and dashes (got ${JSON.stringify(id)})`);
  const where = `the Indicator "${id}"`;
  if (!text(name)) throw new Error(`${where} needs a name`);
  if (shortName !== undefined && !text(shortName)) throw new Error(`${where}'s shortName must be text`);
  if (description !== undefined && typeof description !== "string") throw new Error(`${where}'s description must be text`);
  if (!(INDICATOR_PLACEMENTS as readonly unknown[]).includes(placement)) {
    throw new Error(`${where}'s placement must be one of ${INDICATOR_PLACEMENTS.join(", ")}`);
  }
  if (!Array.isArray(parameters)) throw new Error(`${where}'s parameters must be an array`);
  if (!Array.isArray(outputs) || outputs.length === 0) throw new Error(`${where} needs at least one output`);
  if (fills !== undefined && !Array.isArray(fills)) throw new Error(`${where}'s fills must be an array`);
  if (typeof lookback !== "function") throw new Error(`${where}'s lookback must be a function (params) => number`);
  if (ahead !== undefined && typeof ahead !== "function") throw new Error(`${where}'s ahead must be a function (params) => number`);
  if (typeof calculate !== "function") throw new Error(`${where}'s calculate must be a function ({ bars, params, anchor }) => values`);
  let checkedParameters: IndicatorParameter[];
  let checkedOutputs: IndicatorOutput[];
  let checkedFills: IndicatorFill[];
  try {
    const keys = new Set<string>();
    checkedParameters = parameters.map((p) => checkParameter(p, keys));
    checkLessThan(checkedParameters);
    const outputKeys = new Set<string>();
    checkedOutputs = outputs.map((o) => checkOutput(o, outputKeys));
    // A fill's key shares the outputs' namespace: the chart keeps the User's colours by key.
    const styleKeys = new Set(outputKeys);
    const lineKeys = new Set(checkedOutputs.filter((o) => o.kind !== "histogram").map((o) => o.key));
    checkedFills = ((fills as unknown[] | undefined) ?? []).map((f) => checkFill(f, styleKeys, lineKeys));
  } catch (err) {
    throw new Error(`${where}: ${err instanceof Error ? err.message : String(err)}`);
  }
  const definition: IndicatorDefinition = {
    id,
    name: name as string,
    ...(typeof shortName === "string" && { shortName }),
    ...(typeof description === "string" && description !== "" && { description }),
    placement: placement as IndicatorDefinition["placement"],
    parameters: checkedParameters,
    outputs: checkedOutputs,
    ...(checkedFills.length > 0 && { fills: checkedFills }),
    // Bound, so a class instance's methods keep their `this`, as a Market Data Source's do.
    lookback: (lookback as IndicatorDefinition["lookback"]).bind(raw),
    ...(typeof ahead === "function" && { ahead: (ahead as NonNullable<IndicatorDefinition["ahead"]>).bind(raw) }),
    calculate: (calculate as IndicatorDefinition["calculate"]).bind(raw),
  };
  // Its lookback and ahead must answer for its defaults, so a chart can always load its warmup
  // bars and knows how far its values reach.
  lookbackOf(definition, defaultParams(definition), where);
  aheadOf(definition, defaultParams(definition), where);
  return definition;
}

/** A registered Indicator. */
export interface RegisteredIndicator {
  /** What the core knows it by: its id for the core's own, `<plugin id>:<id>` for a Plugin's. */
  key: string;
  /** The Plugin that registered it; none for the core's own. */
  pluginId?: string;
  /** That Plugin's name as the Plugins page shows it ("tastytrade", pluginDisplayName), for a
   * Price Alert that waits on it (#180); none for the core's own. */
  pluginName?: string;
  /** Whether it can be listed and calculated right now: its Plugin is switched on. */
  enabled: () => boolean;
  definition: IndicatorDefinition;
}

export interface IndicatorRegistry {
  /** Adds a checked Indicator (defineIndicator). A key already taken throws. */
  register(entry: RegisteredIndicator): void;
  /** Every Indicator that can be used right now, the core's first, in registration order. */
  list(): RegisteredIndicator[];
  /** One by key, while it can be used. */
  get(key: string): RegisteredIndicator | undefined;
  /** One by key, whether or not it can be used now: a Price Alert on a Plugin's Indicator (#171)
   * says its Plugin is switched off, rather than that there is no such Indicator. */
  find(key: string): RegisteredIndicator | undefined;
}

export function createIndicatorRegistry(): IndicatorRegistry {
  const entries = new Map<string, RegisteredIndicator>();
  return {
    register(entry) {
      if (entries.has(entry.key)) throw new Error(`the Indicator "${entry.key}" is already registered`);
      entries.set(entry.key, entry);
    },
    list: () => [...entries.values()].filter((e) => e.enabled()),
    get(key) {
      const entry = entries.get(key);
      return entry?.enabled() ? entry : undefined;
    },
    find: (key) => entries.get(key),
  };
}

/** The Plugin an Indicator's key names ("example" of "example:momentum"), or none for the core's. */
const pluginOfKey = (key: string): string | undefined => (key.includes(":") ? key.slice(0, key.indexOf(":")) : undefined);

/**
 * Why an Indicator can't be used now, or null when it can: its Plugin is switched off (named as
 * the Plugins page names it, where it is switched back on, #180), or isn't loaded, or there is no
 * such Indicator. A paused Price Alert (#171) and a template's left-out Indicator (#208) say it.
 */
export function indicatorUnavailable(registry: IndicatorRegistry, key: string): string | null {
  const entry = registry.find(key);
  if (entry?.enabled()) return null;
  const plugin = entry?.pluginId ?? pluginOfKey(key);
  if (entry && plugin) return `the ${entry.pluginName ?? plugin} Plugin is switched off`;
  if (plugin) return `the ${plugin} Plugin isn't loaded`;
  return `there's no Indicator "${key}"`;
}

/** The key a Plugin's Indicator is known by. */
export function pluginIndicatorKey(pluginId: string, id: string): string {
  return `${pluginId}:${id}`;
}

/** Every parameter at its default. */
export function defaultParams(definition: IndicatorDefinition): Record<string, number> {
  return Object.fromEntries(definition.parameters.map((p) => [p.key, p.default]));
}

/** A parameter value an Indicator can't be calculated with. */
export class IndicatorParamsError extends Error {}

/**
 * The parameters to calculate with: each one given, a finite number (whole for an `integer`)
 * within its bounds, else its default when left out, and less than any parameter its `lessThan`
 * names (#174). A value that isn't one throws, saying so.
 * Keys the definition doesn't declare are ignored.
 */
export function resolveParams(definition: IndicatorDefinition, given: unknown): Record<string, number> {
  const raw = isObject(given) ? given : {};
  const params: Record<string, number> = {};
  for (const p of definition.parameters) {
    const value = raw[p.key];
    if (value === undefined || value === null) {
      params[p.key] = p.default;
      continue;
    }
    if (!finite(value) || (p.type === "integer" && !Number.isInteger(value))) {
      throw new IndicatorParamsError(`${p.label} must be a ${p.type === "integer" ? "whole" : "finite"} number`);
    }
    if ((p.min !== undefined && value < p.min) || (p.max !== undefined && value > p.max)) {
      const range = p.min !== undefined && p.max !== undefined ? `from ${p.min} to ${p.max}` : p.min !== undefined ? `${p.min} or more` : `${p.max} or less`;
      throw new IndicatorParamsError(`${p.label} must be ${range}`);
    }
    params[p.key] = value;
  }
  for (const p of definition.parameters) {
    const other = p.lessThan === undefined ? undefined : definition.parameters.find((o) => o.key === p.lessThan);
    if (other && !(params[p.key] < params[other.key])) throw new IndicatorParamsError(`${p.label} must be less than ${other.label}`);
  }
  return params;
}

/** How many warmup bars a definition needs for `params`, from 0 up to MAX_LOOKBACK_BARS. A
 * lookback that throws or answers anything but a whole number of 0 or more throws. */
export function lookbackOf(definition: IndicatorDefinition, params: Record<string, number>, where = `the Indicator "${definition.id}"`): number {
  let bars: unknown;
  try {
    bars = definition.lookback(params);
  } catch (err) {
    throw new Error(`${where}'s lookback failed: ${err instanceof Error ? err.message : String(err)}`);
  }
  if (!finite(bars) || !Number.isInteger(bars) || bars < 0) throw new Error(`${where}'s lookback must answer a whole number of 0 or more`);
  return Math.min(MAX_LOOKBACK_BARS, bars);
}

/** How many bars past the last bar a definition's values reach for `params` (#163), from 0 to
 * MAX_AHEAD_BARS; 0 for one without `ahead`. One that throws or answers anything else throws. */
export function aheadOf(definition: IndicatorDefinition, params: Record<string, number>, where = `the Indicator "${definition.id}"`): number {
  if (!definition.ahead) return 0;
  let bars: unknown;
  try {
    bars = definition.ahead(params);
  } catch (err) {
    throw new Error(`${where}'s ahead failed: ${err instanceof Error ? err.message : String(err)}`);
  }
  if (!finite(bars) || !Number.isInteger(bars) || bars < 0 || bars > MAX_AHEAD_BARS) {
    throw new Error(`${where}'s ahead must answer a whole number from 0 to ${MAX_AHEAD_BARS}`);
  }
  return bars;
}

/**
 * One Indicator calculated over `bars` (oldest first) with checked `params`, its answer checked:
 * every output's values, one per bar and as many more as its `ahead` asks, each finite or null.
 * Anything else (a throw, a missing output, a wrong length, NaN) throws, saying what was wrong.
 */
export async function calculateIndicator(
  definition: IndicatorDefinition,
  bars: readonly IndicatorBar[],
  params: Record<string, number>,
  anchor = 0
): Promise<Record<string, (number | null)[]>> {
  let answer: IndicatorValues;
  try {
    answer = await definition.calculate({ bars, params, anchor: Math.max(0, Math.min(anchor, bars.length)) });
  } catch (err) {
    throw new Error(`its calculation failed: ${err instanceof Error ? err.message : String(err)}`);
  }
  if (!isObject(answer)) throw new Error("its calculation must answer an object of values by output");
  const ahead = aheadOf(definition, params);
  const values: Record<string, (number | null)[]> = {};
  for (const { key } of definition.outputs) {
    const series = (answer as Record<string, unknown>)[key];
    if (!Array.isArray(series) || series.length !== bars.length + ahead) {
      const past = ahead > 0 ? `, and ${ahead} past the last,` : "";
      throw new Error(`its calculation must answer one value per bar${past} for the output "${key}"`);
    }
    values[key] = series.map((v) => {
      if (v === null) return null;
      if (!finite(v)) throw new Error(`its calculation answered a value for "${key}" that is neither a finite number nor null`);
      return v;
    });
  }
  return values;
}

/** The index of the first bar at or after `time` (a Chart Window's first bar); `bars.length`
 * when there is none, and 0 with no time. */
export function anchorIndex(bars: readonly { time: number }[], time: number | undefined): number {
  if (time === undefined) return 0;
  const found = bars.findIndex((b) => b.time >= time);
  return found === -1 ? bars.length : found;
}

/** Points (at bar times, from the first with a value) as one value per bar, null where none. */
export function alignPoints(bars: readonly { time: number }[], points: readonly { time: number; value: number }[]): (number | null)[] {
  const byTime = new Map(points.map((p) => [p.time, p.value]));
  return bars.map((b) => byTime.get(b.time) ?? null);
}
