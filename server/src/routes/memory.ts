// Read/delete surface for Memory Entries (see CONTEXT.md). The AI writes Memory
// Entries itself via the write_memory tool (server/src/llm/memoryTools.ts) during
// a chat turn -- there is no POST/PUT here, since a Memory Entry is AI-authored
// and the user can only delete one, never edit it in place (ADR-0002).
//
// Each User's Memory Entries are their own (ADR-0021, #62): another User's are neither listed
// nor deleted.
import { Router } from "express";
import { currentUser } from "../auth.js";
import { db } from "../db.js";
import { MEMORY_ENTRY_COLUMNS } from "../llm/memoryTools.js";

export const memoryRouter = Router();

memoryRouter.get("/", (req, res) => {
  res.json(
    db
      .prepare(`SELECT ${MEMORY_ENTRY_COLUMNS} FROM memory_entries WHERE user_id = ? ORDER BY created_at DESC, id DESC`)
      .all(currentUser(req).id)
  );
});

memoryRouter.delete("/:id", (req, res) => {
  db.prepare("DELETE FROM memory_entries WHERE id = ? AND user_id = ?").run(req.params.id, currentUser(req).id);
  res.status(204).end();
});
