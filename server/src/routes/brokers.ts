// The Brokers registered by Plugins (ADR-0011, #196), for the UI's account picker. Read-only:
// linking an account makes a Linked Portfolio, which lives under /api/portfolios.
import { Router } from "express";
import { brokerRegistry } from "../plugins/brokers.js";
import { linkedAccountIds, readBrokerAccounts } from "../linkedPortfolios.js";

export const brokersRouter = Router();

/** Every registered Broker, switched on or off, with the limits it declared. */
brokersRouter.get("/", (_req, res) => {
  res.json(brokerRegistry.list());
});

/** A switched-on Broker's accounts, each with the Linked Portfolio it is linked to, if any. */
brokersRouter.get("/:id/accounts", async (req, res) => {
  const broker = brokerRegistry.get(req.params.id);
  if (!broker) return res.status(404).json({ error: `no switched-on Broker "${req.params.id}"` });
  try {
    const accounts = await readBrokerAccounts(broker);
    const linked = linkedAccountIds(req.params.id);
    res.json(accounts.map((a) => ({ ...a, linkedPortfolioId: linked.get(a.id) ?? null })));
  } catch (err) {
    res.status(502).json({ error: `the Broker's accounts couldn't be read: ${err instanceof Error ? err.message : String(err)}` });
  }
});
