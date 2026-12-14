/** `Number("")` is `0`, not `NaN` -- an empty-string query param would otherwise
 * silently pass validation as a real numeric value (see issue eodgooch/OpenTerminal#92's fix). Shared by
 * every route that parses a numeric query param by hand (zod is used for POST bodies
 * elsewhere, but these are GET routes identifying a resource by its natural key via
 * query params, not a request body). */
export function parseNumericQueryParam(raw: unknown): number {
  return typeof raw === "string" && raw.trim() !== "" ? Number(raw) : NaN;
}
