import { z } from "zod";

// A Spread Close (ADR-0022): `quantity` contracts of a hand-entered Credit Spread closed at
// `price`, one net debit per share for both Legs together, as a Broker reports a spread's
// closing order. Shared by the AI's propose_close_credit_spread and the CLOSE_SPREAD confirm,
// so a confirmed close is validated with the schema it was proposed with.
export const spreadCloseSchema = z.object({
  spread_id: z.string().min(1),
  quantity: z.number().positive(),
  price: z.number().nonnegative(),
  executed_at: z.string().min(1),
});

export type SpreadClose = z.infer<typeof spreadCloseSchema>;
