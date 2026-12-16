"use client";

import { useEffect, useState, type CSSProperties } from "react";

/** How far apart neighbouring cells start their flip. */
const FLIP_STAGGER_MS = 55;
/** One cell's flip; board.css reads it as --so-flip-ms. */
const FLIP_MS = 300;

/**
 * When each text set to flip in first did so on this page load (client only, written after
 * mount). The sign-in page swaps its panel under the same wordmark, which remounts it: a flip-in
 * still running carries on from about where it was, and one that has finished stays still.
 */
const flipInStarted = new Map<string, number>();

/**
 * The characters `text` shows, one a cell. On flap faces, in capitals, a space as a blank cell,
 * padded with blanks to `cells`; plain, as written.
 */
function cellsOf(text: string, cells: number, plain = false): string[] {
  if (plain) return Array.from(text);
  const chars = Array.from(text.toUpperCase(), (char) => (char === " " ? "" : char));
  while (chars.length < cells) chars.push("");
  return chars;
}

/** Whether a cell has a character to flip: not a blank cell or a space. */
const lettered = (char: string) => char.trim() !== "";

function prefersReducedMotion(): boolean {
  return typeof window !== "undefined" && typeof window.matchMedia === "function"
    ? window.matchMedia("(prefers-reduced-motion: reduce)").matches
    : false;
}

interface Face {
  text: string;
  /** The `flipOn` the face was drawn for: its turning true flips every lettered cell. */
  cue: boolean;
  /** The `flipTurn` the face was drawn for: its changing flips every lettered cell. */
  flipTurn: number | undefined;
  /** Counts the flips, so a cell that flips again restarts its flip. */
  turn: number;
  /** Which cells flip into place this turn. */
  flips: boolean[];
  /** How far into this turn's flip the cells already are, in ms: a flip-in carried on after a remount. */
  lag: number;
}

/** The first face: still, or flipping in (from about where an earlier mount's flip-in has got to). */
function firstFace(text: string, chars: string[], flipIn: boolean, cue: boolean, flipTurn: number | undefined): Face {
  const started = flipIn ? flipInStarted.get(text) : undefined;
  const lag = started === undefined ? 0 : Date.now() - started;
  const letters = chars.filter(lettered).length;
  const flipping = flipIn && lag < (letters - 1) * FLIP_STAGGER_MS + FLIP_MS;
  return { text, cue, flipTurn, turn: 0, flips: chars.map((char) => flipping && lettered(char)), lag: flipping ? lag : 0 };
}

/**
 * The face after `text`, `cue` or `flipTurn` changed: the cells whose character changed flip, or
 * with `cue` turning true or a new `flipTurn` every lettered cell does; with reduced motion none
 * do, nor with `onTurnOnly` unless cued. `cue` turning false alone leaves the face as it was.
 */
function nextFace(
  face: Face,
  text: string,
  chars: string[],
  cells: number,
  plain: boolean,
  cue: boolean,
  flipTurn: number | undefined,
  onTurnOnly: boolean
): Face {
  const cued = (cue && !face.cue) || flipTurn !== face.flipTurn;
  if (text === face.text && !cued) return { ...face, cue };
  const before = cellsOf(face.text, cells, plain);
  const reduceMotion = prefersReducedMotion() || (onTurnOnly && !cued);
  return {
    text,
    cue,
    flipTurn,
    turn: face.turn + 1,
    // A plain space has no face, so never flips; a flap cell gone blank does.
    flips: chars.map((char, i) => !reduceMotion && (plain ? lettered(char) && (char !== before[i] || cued) : char !== before[i] || (cued && lettered(char)))),
    lag: 0,
  };
}

/**
 * Text set on split-flap cells, one character a cell, the signed-out pages' board voice (#73).
 * Assistive tech reads `text` once, as written; the cells are drawn for the eye only.
 *
 * When `text` changes, the cells whose character changed flip into place one after another, as
 * a departure board's do (#75). With `flipIn` every cell with a letter flips in on load, from the
 * server's markup on; with `flipOn` they all flip again whenever it turns true. The flip animates
 * only the cells' transform and opacity (board.css), and `cells` pads the text with blank
 * cells so a longer or shorter text never moves its neighbours. When the reader prefers reduced
 * motion the text swaps in one step: no cell is marked to flip on a change, and board.css
 * animates no cell, the flip-in's included.
 *
 * `flipTurn` flips every lettered cell each time it changes, even when the text didn't: a
 * Settings row's value flips when it is saved (#87). `plain` draws the characters in the
 * surrounding text's face and case, without flap faces or padding (a model name or a base URL a
 * reader typed, which capitals would misstate), and flips them the same way. With `onTurnOnly`
 * only a new `flipTurn` (or `flipOn`) flips it: a new text otherwise swaps in still, as the
 * Accounts chart's readout does for a hovered day (#100).
 */
export default function FlapText({
  text,
  className,
  cells = 0,
  flipIn = false,
  flipOn = false,
  flipTurn,
  plain = false,
  onTurnOnly = false,
}: {
  text: string;
  className?: string;
  cells?: number;
  flipIn?: boolean;
  flipOn?: boolean;
  flipTurn?: number;
  plain?: boolean;
  onTurnOnly?: boolean;
}) {
  const chars = cellsOf(text, cells, plain);
  const [drawn, setFace] = useState<Face>(() => firstFace(text, chars, flipIn, flipOn, flipTurn));
  let face = drawn;
  if (face.text !== text || face.cue !== flipOn || face.flipTurn !== flipTurn) {
    // Derived during render, so the new characters never show still for a frame first.
    face = nextFace(face, text, chars, cells, plain, flipOn, flipTurn, onTurnOnly);
    setFace(face);
  }

  useEffect(() => {
    if (flipIn && !flipInStarted.has(text)) flipInStarted.set(text, Date.now());
  }, [flipIn, text]);

  // Plain text goes back to one run of text once its flip is over, so its kerning and an
  // ellipsis that cuts it short are the surrounding text's again.
  const flipCount = face.flips.filter(Boolean).length;
  const flipTurnShown = face.turn;
  useEffect(() => {
    if (!plain || flipCount === 0) return;
    const timer = setTimeout(
      () => setFace((f) => (f.turn === flipTurnShown ? { ...f, flips: f.flips.map(() => false) } : f)),
      (flipCount - 1) * FLIP_STAGGER_MS + FLIP_MS
    );
    return () => clearTimeout(timer);
  }, [plain, flipCount, flipTurnShown]);

  const base = plain ? "so-flip-text" : "so-flap";
  if (plain && flipCount === 0) return <span className={className ? `${base} ${className}` : base}>{text}</span>;
  let stagger = 0;
  return (
    <span className={className ? `${base} ${className}` : base}>
      <span className="sr-only">{text}</span>
      {chars.map((char, i) => {
        const flip = face.flips[i];
        const timing = flip && { "--so-flip-delay": `${stagger++ * FLIP_STAGGER_MS - face.lag}ms`, "--so-flip-ms": `${FLIP_MS}ms` };
        return (
          <span
            key={flip ? `${face.turn}:${i}` : i}
            className={plain ? "so-flip-char" : "so-flap-cell"}
            data-flip={flip ? "" : undefined}
            aria-hidden="true"
            style={timing ? (timing as CSSProperties) : undefined}
          >
            {char}
          </span>
        );
      })}
    </span>
  );
}
