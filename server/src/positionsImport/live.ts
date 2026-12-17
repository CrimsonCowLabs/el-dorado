// The running server's Positions Import service (#111): service.ts's on terminal.db, opened on
// first use rather than when a module imports it. Kept apart from the service so its tests open
// their own.
import { db } from "../db.js";
import { openPositionsImportService, type PositionsImportService } from "./service.js";

let service: PositionsImportService | null = null;

/** The Positions Import service on the server's terminal.db. */
export function livePositionsImport(): PositionsImportService {
  service ??= openPositionsImportService({ db });
  return service;
}
