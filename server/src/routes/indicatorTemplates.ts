// The Indicator templates HTTP API (#208): the current User's templates of a chart's Indicators,
// behind the X-Api-Key check like every other route of a User's own data. Each User has their own
// (ADR-0021): no answer ever holds another User's, and an id names a template only among theirs.
//
//   GET    /api/indicator-templates      -> { templates: [template] }, by name whatever its case
//   POST   /api/indicator-templates      { name, indicators, paneSizes? } -> 201 { template }
//   PATCH  /api/indicator-templates/:id  { name?, indicators?, paneSizes? } -> { template }; the
//                                          Indicators sent (with their pane sizes) replace its own
//   DELETE /api/indicator-templates/:id  -> 204
//
// where template is { id, name, indicators, paneSizes, createdAt, updatedAt, unavailable }, its
// Indicators as a chart keeps them (indicatorTemplates.ts), and `unavailable` those of its copies
// that can't be applied now, each { id, indicator, name, reason }: its Indicator's name (its key
// when it isn't registered) and why, as a paused Price Alert says it ("the congress-pro Plugin is
// switched off", "there's no Indicator ..."). The chart applies the rest and names these.
//
// A name is 1 to TEMPLATE_NAME_MAX_LENGTH characters, unlike any other of the User's (whatever the
// case); a template holds 1 to TEMPLATE_INDICATORS_MAX copies. Anything else answers 400, a name
// taken or one template too many (TEMPLATES_PER_USER) 409, and an id the User has none by 404;
// none of them changes what is stored. An Indicator that isn't registered, or is switched off, is
// kept, so the template applies it again once it is back.
import { Router, type Express, type Response } from "express";
import { currentUser, requireApiKey } from "../auth.js";
import { indicatorUnavailable, type IndicatorRegistry } from "../indicators/registry.js";
import {
  TEMPLATE_INDICATORS_MAX,
  TEMPLATE_NAME_MAX_LENGTH,
  TEMPLATES_PER_USER,
  type IndicatorTemplate,
  type IndicatorTemplateStore,
  type TemplateRefusal,
} from "../indicatorTemplates.js";

const REFUSALS: Record<TemplateRefusal, [number, string]> = {
  invalid: [
    400,
    `A template's name is 1 to ${TEMPLATE_NAME_MAX_LENGTH} characters, and it holds 1 to ${TEMPLATE_INDICATORS_MAX} of a chart's Indicators: { name, indicators: [{ id, indicator, params, styles }], paneSizes }.`,
  ],
  taken: [409, "Another of your Indicator templates has that name."],
  missing: [404, "There's no such Indicator template."],
  full: [409, `You keep at most ${TEMPLATES_PER_USER} Indicator templates: delete one first.`],
};

/** A path's id as a number, or null when it isn't one. */
const idOf = (raw: string) => (/^\d{1,15}$/.test(raw) ? Number(raw) : null);

function templatesRouter(store: IndicatorTemplateStore, registry: IndicatorRegistry) {
  const router = Router();

  /** A template as the API answers it, with the copies it can't apply now and why. */
  const view = (template: IndicatorTemplate) => ({
    ...template,
    unavailable: template.indicators.flatMap(({ id, indicator }) => {
      const reason = indicatorUnavailable(registry, indicator);
      return reason === null ? [] : [{ id, indicator, name: registry.find(indicator)?.definition.name ?? indicator, reason }];
    }),
  });

  const answer = (res: Response, result: IndicatorTemplate | TemplateRefusal, status = 200) => {
    if (typeof result === "string") {
      const [code, error] = REFUSALS[result];
      return res.status(code).json({ error });
    }
    res.status(status).json({ template: view(result) });
  };

  router.get("/", (req, res) => {
    res.json({ templates: store.list(currentUser(req).id).map(view) });
  });

  router.post("/", (req, res) => {
    const { name, indicators, paneSizes } = req.body ?? {};
    answer(res, store.create(currentUser(req).id, name, { indicators, paneSizes }), 201);
  });

  router.patch("/:id", (req, res) => {
    const id = idOf(req.params.id);
    if (id === null) return answer(res, "missing");
    const { name, indicators, paneSizes } = req.body ?? {};
    if (name === undefined && indicators === undefined) return res.status(400).json({ error: "Send a new name, Indicators, or both." });
    answer(res, store.update(currentUser(req).id, id, { name, content: indicators === undefined ? undefined : { indicators, paneSizes } }));
  });

  router.delete("/:id", (req, res) => {
    const id = idOf(req.params.id);
    if (id === null || !store.remove(currentUser(req).id, id)) return answer(res, "missing");
    res.status(204).end();
  });

  return router;
}

/** Mounts the templates API at /api/indicator-templates behind the X-Api-Key check. It reads the
 * API's blanket express.json() body, so it is mounted after it; a template is well under its 100 KB. */
export function mountIndicatorTemplateRoutes(app: Express, store: IndicatorTemplateStore, registry: IndicatorRegistry): void {
  app.use("/api/indicator-templates", requireApiKey, templatesRouter(store, registry));
}
