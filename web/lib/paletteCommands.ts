// Commands the Command Palette offers alongside symbol search. Each one names a store
// action by id; CommandPalette maps the id to what it does.

export type PaletteCommandId = "settings" | "tour";

export type PaletteCommand = { id: PaletteCommandId; label: string; hint: string };

export const PALETTE_COMMANDS: PaletteCommand[] = [
  { id: "settings", label: "Settings", hint: "LLM Provider, model and market-data keys" },
  { id: "tour", label: "Take the tour", hint: "A walk through the workspace" },
];

/** Shorter queries are left to symbol search, so a ticker like "SE" never opens a command. */
const MIN_QUERY_LENGTH = 3;

/** The commands whose name starts with what's typed (case-insensitive). None for an empty
 * or short query, so Enter on an empty palette still does nothing. */
export function matchPaletteCommands(query: string): PaletteCommand[] {
  const q = query.trim().toLowerCase();
  if (q.length < MIN_QUERY_LENGTH) return [];
  return PALETTE_COMMANDS.filter((c) => c.label.toLowerCase().startsWith(q));
}
