// The Brokers registered by Plugins (ADR-0011, eodgooch/OpenTerminal#196), for the UI's account picker. Read-only:
// linking an account makes a Linked Portfolio, which lives under /api/portfolios.
import { Router } from "express";
import { currentUser } from "../auth.js";
import { brokerRegistry } from "../plugins/brokers.js";
import { readBrokerAccounts, withLinkedPortfolios } from "../linkedPortfolios.js";

export const brokersRouter = Router();

/** Every registered Broker, switched on or off, with the limits it declared. */
brokersRouter.get("/", (_req, res) => {
  res.json(brokerRegistry.list());
});

/** A switched-on Broker's accounts, each with the User's Linked Portfolio it is linked to, if any. */
brokersRouter.get("/:id/accounts", async (req, res) => {
  const broker = brokerRegistry.get(req.params.id, currentUser(req).id);
  if (!broker) return res.status(404).json({ error: `no switched-on Broker "${req.params.id}"` });
  try {
    res.json(withLinkedPortfolios(currentUser(req).id, req.params.id, await readBrokerAccounts(broker)));
  } catch (err) {
    res.status(502).json({ error: `the Broker's accounts couldn't be read: ${err instanceof Error ? err.message : String(err)}` });
  }
});
