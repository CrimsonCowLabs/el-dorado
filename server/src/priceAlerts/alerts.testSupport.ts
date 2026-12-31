// For tests: an alert of one condition written with that condition's fields on the alert itself,
// as the API took it before #200, and the condition list it is kept as.
import type { PriceAlertInput } from "./alerts.js";
import { conditionOfFields, type Condition } from "./conditions.js";

/** An alert of one condition, its fields on the alert itself. */
export type OneConditionAlert = Omit<PriceAlertInput, "conditions" | "symbol"> & Condition & { symbol: string };

/** The alert as it is kept: a list of its one condition. */
export function listed(alert: OneConditionAlert): PriceAlertInput & { symbol: string } {
  const { condition, price, target, ...rest } = alert;
  return { ...rest, conditions: [conditionOfFields({ condition, price, target })] };
}
