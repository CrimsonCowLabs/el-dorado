"use client";

import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useState } from "react";
import type { IndicatorInfo } from "../../lib/indicatorsApi";
import {
  appliedMessage,
  applyTemplate,
  createIndicatorTemplate,
  deleteIndicatorTemplate,
  fetchIndicatorTemplates,
  INDICATOR_TEMPLATES_QUERY_KEY,
  replaceIndicatorTemplate,
  TEMPLATE_NAME_MAX_LENGTH,
  templateOfChart,
  type IndicatorTemplate,
  type TemplateApplyMode,
  type TemplateContent,
} from "../../lib/indicatorTemplates";

/**
 * The Indicators dialog's templates (#208): the chart's Indicators saved under a name (over the
 * template of that name, whatever its case, when there is one), and each of the User's templates
 * applied to the chart, replacing its Indicators or adding to them, or deleted. Applying one says
 * what it left out (a switched-off Plugin's Indicator) or found on the chart already.
 */
export default function ChartIndicatorTemplates({
  chart,
  infos,
  onApply,
}: {
  /** The chart's Indicators and panes' sizes. */
  chart: TemplateContent;
  /** Every Indicator usable now; undefined until the server has listed them. */
  infos: readonly IndicatorInfo[] | undefined;
  onApply: (next: TemplateContent) => void;
}) {
  const client = useQueryClient();
  const { data: templates, error: listError } = useQuery({ queryKey: INDICATOR_TEMPLATES_QUERY_KEY, queryFn: fetchIndicatorTemplates });
  const [name, setName] = useState("");
  const [message, setMessage] = useState<string | null>(null);
  const refresh = () => client.invalidateQueries({ queryKey: INDICATOR_TEMPLATES_QUERY_KEY });

  const trimmed = name.trim();
  const existing = templates?.find((t) => t.name.toLowerCase() === trimmed.toLowerCase());
  const save = useMutation({
    mutationFn: () => (existing ? replaceIndicatorTemplate(existing.id, trimmed, templateOfChart(chart)) : createIndicatorTemplate(trimmed, templateOfChart(chart))),
    onSuccess: (template) => {
      setName("");
      setMessage(`Saved "${template.name}".`);
      void refresh();
    },
    onError: (err) => setMessage(`Couldn't save the template: ${(err as Error).message}`),
  });
  const remove = useMutation({
    mutationFn: (template: IndicatorTemplate) => deleteIndicatorTemplate(template.id),
    onSuccess: (_, template) => {
      setMessage(`Deleted "${template.name}".`);
      void refresh();
    },
    onError: (err) => setMessage(`Couldn't delete the template: ${(err as Error).message}`),
  });

  const apply = (template: IndicatorTemplate, mode: TemplateApplyMode) => {
    if (!infos) return;
    const applied = applyTemplate(chart, template, infos, mode);
    onApply(applied.next);
    setMessage(appliedMessage(template.name, applied));
  };

  const canSave = trimmed.length > 0 && trimmed.length <= TEMPLATE_NAME_MAX_LENGTH && chart.indicators.length > 0 && !save.isPending;
  return (
    <>
      <div className="chart-indicators-heading">Templates</div>
      <form
        className="chart-indicators-template-save"
        onSubmit={(e) => {
          e.preventDefault();
          if (canSave) save.mutate();
        }}
      >
        <input
          className="chart-indicators-search"
          type="text"
          placeholder="Template name"
          aria-label="Template name"
          maxLength={TEMPLATE_NAME_MAX_LENGTH}
          value={name}
          onChange={(e) => setName(e.target.value)}
        />
        <button
          type="submit"
          className="chart-btn"
          disabled={!canSave}
          title={chart.indicators.length === 0 ? "Add an Indicator to save it as a template" : "Save this chart's Indicators, with their settings and panes"}
        >
          {existing ? "Update" : "Save"}
        </button>
      </form>
      {message && (
        <div className="chart-indicators-note" role="status">
          {message}
        </div>
      )}
      <ul className="chart-indicators-list" aria-label="Templates">
        {listError && <li className="chart-indicators-note down">Templates unavailable: {(listError as Error).message}</li>}
        {templates?.length === 0 && <li className="chart-indicators-note">No templates yet: name this chart&apos;s Indicators to save them.</li>}
        {templates?.map((template) => (
          <li key={template.id} className="chart-indicators-copy">
            <div className="chart-indicators-row">
              <span className="chart-indicators-label" title={`${template.indicators.length} Indicator${template.indicators.length === 1 ? "" : "s"}`}>
                {template.name}
              </span>
              <button
                type="button"
                className="chart-btn"
                disabled={!infos}
                aria-label={`Replace this chart's Indicators with ${template.name}`}
                title="Replace this chart's Indicators with the template's"
                onClick={() => apply(template, "replace")}
              >
                Replace
              </button>
              <button
                type="button"
                className="chart-btn"
                disabled={!infos}
                aria-label={`Add ${template.name} to this chart's Indicators`}
                title="Add the template's Indicators to this chart's"
                onClick={() => apply(template, "add")}
              >
                Add
              </button>
              <button
                type="button"
                className="chart-btn"
                aria-label={`Delete the template ${template.name}`}
                disabled={remove.isPending}
                onClick={() => remove.mutate(template)}
              >
                Delete
              </button>
            </div>
          </li>
        ))}
      </ul>
    </>
  );
}
