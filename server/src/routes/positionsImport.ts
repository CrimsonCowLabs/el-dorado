// A Positions Import's routes (ADR-0024, #103), mounted at /api/portfolios/positions-import behind
// the API key like the rest of /api/portfolios. Every one is the current User's own (ADR-0021).
//
//   POST /preview { text, choices? } -> Preview (positionsImport/service.ts): what the positions
//     file would change, account by account. Writes nothing. 400 for a file it can't read.
//   POST /apply { text, choices? } -> { applied: [{ accountNumber, portfolioId, importId }], preview }
//     Applies every account with changes, not refused, at once. 409 (writing nothing) while an
//     account's choice has a problem; 400 for a file it can't read.
//   POST /:importId/undo -> { portfolioId, removed }: undoes a Portfolio's latest import. 404 for
//     no such import of the User's, 409 for one already undone or not the latest.
//
// `choices` maps an account number the Portfolios don't know yet to { portfolioId } or
// { create: { name, accountType } }; one left out is created as the preview suggests.
import { Router } from "express";
import { z } from "zod";
import { accountTypeSchema } from "../accountTypes.js";
import { currentUser } from "../auth.js";
import { PositionsFileError } from "../positionsImport/parsers.js";
import { applyPositionsImport, previewPositionsImport, undoPositionsImport } from "../positionsImport/service.js";

/** The largest positions file accepted, in characters: far beyond any real account's. */
const MAX_FILE_CHARS = 1_000_000;

const bodySchema = z.object({
  text: z.string().min(1).max(MAX_FILE_CHARS),
  choices: z
    .record(
      z.string(),
      z.union([
        z.object({ portfolioId: z.number().int().positive() }).strict(),
        z.object({ create: z.object({ name: z.string().max(64), accountType: accountTypeSchema }).strict() }).strict(),
      ])
    )
    .optional(),
});

export const positionsImportRouter = Router();

positionsImportRouter.post("/preview", (req, res) => {
  const parsed = bodySchema.safeParse(req.body);
  if (!parsed.success) return res.status(400).json({ error: parsed.error.message });
  try {
    res.json(previewPositionsImport(currentUser(req).id, parsed.data.text, parsed.data.choices));
  } catch (err) {
    if (err instanceof PositionsFileError) return res.status(400).json({ error: err.message });
    throw err;
  }
});

positionsImportRouter.post("/apply", (req, res) => {
  const parsed = bodySchema.safeParse(req.body);
  if (!parsed.success) return res.status(400).json({ error: parsed.error.message });
  try {
    const result = applyPositionsImport(currentUser(req).id, parsed.data.text, parsed.data.choices);
    if (!result.ok) return res.status(result.status).json({ error: result.error, preview: result.preview });
    res.json({ applied: result.applied, preview: result.preview });
  } catch (err) {
    if (err instanceof PositionsFileError) return res.status(400).json({ error: err.message });
    throw err;
  }
});

positionsImportRouter.post("/:importId/undo", (req, res) => {
  const importId = Number(req.params.importId);
  if (!Number.isInteger(importId) || importId <= 0) return res.status(404).json({ error: "no such Positions Import" });
  const result = undoPositionsImport(currentUser(req).id, importId);
  if (!result.ok) return res.status(result.status).json({ error: result.error });
  res.json({ portfolioId: result.portfolioId, removed: result.removed });
});
