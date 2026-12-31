import { apiDelete, apiGet, apiPatch, apiPost } from "./api";
import { indicatorLabel, paramsOf } from "./chartIndicators";
import { MAX_CHART_INDICATORS, newIndicatorId, type ChartIndicator, type ChartState } from "./chartState";
import type { IndicatorInfo } from "./indicatorsApi";

/**
 * Indicator templates (#208): a chart's Indicators, with their parameters, colours and panes'
 * sizes, saved by name on the server for the User, and applied to any chart from its Indicators
 * dialog, replacing the chart's Indicators or adding to them.
 *
 * Applying one leaves out each copy whose Indicator can't be drawn now (its Plugin switched off,
 * or no longer registered at all) and names it with the server's reason; it is applied again once
 * it is back. "Replace" puts the template's copies, and its panes' sizes (the price pane's too),
 * in place of the chart's. "Add" keeps the chart's copies and its panes' sizes, and puts each of
 * the template's after them with its pane's size, unless the chart already shows that Indicator
 * at the same parameters (whatever its colours): that one is kept as it is on the chart and named.
 * A copy whose id the chart has taken gets a new one. Past MAX_CHART_INDICATORS the rest are left
 * out and named. A copy calculated from another's output (#209) reads that copy as placed on the
 * chart: by its new id, or the chart's own copy it matched; and is left out, named, when that one
 * is. It matches one already on the chart only when that one reads the same.
 */

/** What a template holds: a chart's copies, as its state keeps them, and its panes' sizes. */
export type TemplateContent = Pick<ChartState, "indicators" | "paneSizes">;

/** One of a template's copies the server says can't be applied now, and why. */
export type UnavailableCopy = { id: string; indicator: string; name: string; reason: string };

export type IndicatorTemplate = TemplateContent & {
  id: number;
  name: string;
  createdAt: string;
  updatedAt: string;
  unavailable: UnavailableCopy[];
};

export type TemplateApplyMode = "replace" | "add";

export const INDICATOR_TEMPLATES_PATH = "/api/indicator-templates";
export const INDICATOR_TEMPLATES_QUERY_KEY = ["indicator-templates"] as const;
/** A template name's longest length (the server's TEMPLATE_NAME_MAX_LENGTH). */
export const TEMPLATE_NAME_MAX_LENGTH = 64;

export async function fetchIndicatorTemplates(): Promise<IndicatorTemplate[]> {
  const body = await apiGet<{ templates?: unknown }>(INDICATOR_TEMPLATES_PATH);
  if (!Array.isArray(body.templates)) throw new Error("The server didn't list the templates.");
  return body.templates as IndicatorTemplate[];
}
export const createIndicatorTemplate = (name: string, content: TemplateContent) =>
  apiPost<{ template: IndicatorTemplate }>(INDICATOR_TEMPLATES_PATH, { name, ...content }).then((r) => r.template);
/** A template saved over: what it holds replaced, and its name as typed (another case, say). */
export const replaceIndicatorTemplate = (id: number, name: string, content: TemplateContent) =>
  apiPatch<{ template: IndicatorTemplate }>(`${INDICATOR_TEMPLATES_PATH}/${id}`, { name, ...content }).then((r) => r.template);
export const deleteIndicatorTemplate = (id: number) => apiDelete(`${INDICATOR_TEMPLATES_PATH}/${id}`);

/** What a template saved from the chart holds: every copy on it (one whose Plugin is switched off
 * too), and the sizes of the price pane and of the copies' panes. */
export function templateOfChart(state: TemplateContent): TemplateContent {
  const panes = new Set(["price", ...state.indicators.map((c) => c.id)]);
  return {
    indicators: state.indicators.map((c) => structuredClone(c)),
    paneSizes: Object.fromEntries(Object.entries(state.paneSizes).filter(([pane]) => panes.has(pane))),
  };
}

export type TemplateApplied = {
  /** The chart's Indicators and panes' sizes with the template applied. */
  next: TemplateContent;
  /** The copies left out, each named with why ("Momentum (the example Plugin is switched off)"). */
  leftOut: string[];
  /** The copies the chart already showed, so weren't added again ("SMA 20"). */
  alreadyShown: string[];
};

/** A template applied to the chart, replacing its Indicators or adding to them (see above). */
export function applyTemplate(
  chart: TemplateContent,
  template: Pick<IndicatorTemplate, "indicators" | "paneSizes" | "unavailable">,
  infos: readonly IndicatorInfo[],
  mode: TemplateApplyMode
): TemplateApplied {
  const byKey = new Map(infos.map((i) => [i.key, i]));
  const leftOut: string[] = [];
  const alreadyShown: string[] = [];
  const indicators: ChartIndicator[] = mode === "replace" ? [] : [...chart.indicators];
  const paneSizes: Record<string, number> = mode === "replace" ? (template.paneSizes.price === undefined ? {} : { price: template.paneSizes.price }) : { ...chart.paneSizes };
  const sameParams = (a: Record<string, number>, b: Record<string, number>) => Object.keys(a).every((k) => a[k] === b[k]);
  const byId = new Map(template.indicators.map((c) => [c.id, c]));
  // What became of each of the template's copies, by its id: the id it has on the chart (its
  // own, a new one, or the chart's copy it matched), or null when it was left out.
  const placed = new Map<string, { id: string; label: string } | null>();

  // A copy's source (#209) is placed first, so its reference can name the source's id on the
  // chart; one whose source was left out is left out too, as it can't be calculated.
  const place = (copy: ChartIndicator): { id: string; label: string } | null => {
    if (placed.has(copy.id)) return placed.get(copy.id)!;
    placed.set(copy.id, null); // a cycle: the server refuses a template with one
    const info = byKey.get(copy.indicator);
    if (!info) {
      const why = template.unavailable.find((u) => u.id === copy.id);
      leftOut.push(why ? `${why.name} (${why.reason})` : `${copy.indicator} (not available)`);
      return null;
    }
    const sourceCopy = copy.source && byId.get(copy.source.copy);
    const from = sourceCopy ? place(sourceCopy) : null;
    const base = indicatorLabel({ copy, info });
    if (copy.source && !from) {
      leftOut.push(`${base} (its source was left out)`);
      return null;
    }
    const source = copy.source && from ? { copy: from.id, output: copy.source.output } : undefined;
    const label = from && source ? `${base} (${from.label})` : base;
    const params = paramsOf({ copy, info });
    if (mode === "add") {
      const same = chart.indicators.find(
        (c) =>
          c.indicator === copy.indicator &&
          sameParams(params, paramsOf({ copy: c, info })) &&
          (source ? c.source?.copy === source.copy && c.source.output === source.output : !c.source)
      );
      if (same) {
        alreadyShown.push(label);
        const kept = { id: same.id, label };
        placed.set(copy.id, kept);
        return kept;
      }
    }
    if (indicators.length >= MAX_CHART_INDICATORS) {
      leftOut.push(`${label} (a chart shows at most ${MAX_CHART_INDICATORS} Indicators)`);
      return null;
    }
    const id = indicators.some((c) => c.id === copy.id) ? newIndicatorId(copy.indicator, indicators) : copy.id;
    const { source: _, ...rest } = structuredClone(copy);
    indicators.push({ ...rest, id, ...(source && { source }) });
    const size = template.paneSizes[copy.id];
    if (size !== undefined) paneSizes[id] = size;
    const made = { id, label };
    placed.set(copy.id, made);
    return made;
  };
  for (const copy of template.indicators) place(copy);
  return { next: { indicators, paneSizes }, leftOut, alreadyShown };
}

/** What applying a template tells the User: that it was applied, and what it left out or found on the chart already. */
export function appliedMessage(name: string, { leftOut, alreadyShown }: Pick<TemplateApplied, "leftOut" | "alreadyShown">): string {
  return [
    `Applied "${name}".`,
    ...(leftOut.length > 0 ? [`Left out: ${leftOut.join(", ")}.`] : []),
    ...(alreadyShown.length > 0 ? [`Already on the chart: ${alreadyShown.join(", ")}.`] : []),
  ].join(" ");
}
