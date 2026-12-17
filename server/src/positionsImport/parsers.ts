// The positions file parsers of a Positions Import (ADR-0024, #103): code, not the AI, reads a
// broker's positions file, since its format is exact and the numbers matter. Each broker's format
// is one PositionsParser (format.ts); parsePositionsFile picks the one that recognizes a file.
// Fidelity's Portfolio Positions CSV is the only one so far.
import { fidelityParser } from "./fidelity.js";
import { PositionsFileError, type PositionsFile, type PositionsParser } from "./format.js";

export * from "./format.js";

export const POSITIONS_PARSERS: readonly PositionsParser[] = [fidelityParser];

/** Reads a positions file with the parser that recognizes it; PositionsFileError when none does or it can't be read. */
export function parsePositionsFile(text: string): PositionsFile {
  const parser = POSITIONS_PARSERS.find((p) => p.recognizes(text));
  if (!parser) {
    throw new PositionsFileError(
      `This isn't a positions file El Dorado can read. It reads ${POSITIONS_PARSERS.map((p) => `${p.label}'s`).join(", ")} Portfolio Positions CSV.`
    );
  }
  return parser.parse(text);
}

