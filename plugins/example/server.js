// @ts-check
// The example plugin's server entry. Plain JavaScript (type-checked through JSDoc) so the API
// server can import it as-is, in dev and from the compiled dist/, with no build step.
//
// Registers:
//   - GET /api/plugins/example/proverb[?topic=risk|trend|patience|crowd]  (behind the API key)
//   - the AI tool `example_market_proverb`
import express from "express";
import { TOPICS, pickProverb } from "./proverbs.js";

/** @type {import("@openterminal/plugin-api").ServerPluginEntry} */
export default function registerExamplePlugin(api) {
  api.registerAiTool({
    def: {
      name: "example_market_proverb",
      description:
        "Returns a classic market proverb, optionally about one topic. Provided by the OpenTerminal example plugin; use it when the user asks for a trading proverb or saying.",
      parameters: {
        type: "object",
        properties: {
          topic: { type: "string", description: "What the proverb should be about.", enum: [...TOPICS] },
        },
      },
    },
    run: async (args) => ({ ...pickProverb(args.topic), source: "OpenTerminal example plugin" }),
  });

  const router = express.Router();
  router.get("/proverb", (req, res) => {
    res.json({ ...pickProverb(req.query.topic), servedAt: new Date().toISOString() });
  });
  api.registerRouter(router);
}
