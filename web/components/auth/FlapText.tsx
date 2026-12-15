"use client";

import { useEffect, useState, type CSSProperties } from "react";

/** How far apart neighbouring cells start their flip. */
const FLIP_STAGGER_MS = 55;
/** One cell's flip: the `so-flap-turn` animation's duration in signedOut.css. Keep the two equal. */
const FLIP_MS = 300;

/**
 * When each text set to flip in first did so on this page load (client only). The sign-in page
 * swaps its panel under the same wordmark, which remounts it: a flip-in still running carries on
 * from where it was, and one that has finished stays still.
 */
const flipInStarted = new Map<string, number>();

/** The characters `text` shows, one a cell, a space as a blank cell, padded with blanks to `cells`. */
function cellsOf(text: string, cells: number): string[] {
  const chars = Array.from(text.toUpperCase(), (char) => (char === " " ? "" : char));
  while (chars.length < cells) chars.push("");
  return chars;
}

function prefersReducedMotion(): boolean {
  return typeof window !== "undefined" && typeof window.matchMedia === "function"
    ? window.matchMedia("(prefers-reduced-motion: reduce)").matches
    : false;
}

interface Face {
  text: string;
  /** Counts the changes, so a cell that flips again restarts its flip. */
  turn: number;
  /** Which cells flip into place this turn. */
  flips: boolean[];
  /** How far into this turn's flip the cells already are, in ms: a flip-in carried on after a remount. */
  lag: number;
}

/** The first face: still, or flipping in (from wherever an earlier mount's flip-in has got to). */
function firstFace(text: string, chars: string[], flipIn: boolean): Face {
  const started = flipIn ? flipInStarted.get(text) : undefined;
  const lag = started === undefined ? 0 : Date.now() - started;
  const letters = chars.filter((char) => char !== "").length;
  const flipping = flipIn && lag < (letters - 1) * FLIP_STAGGER_MS + FLIP_MS;
  return { text, turn: 0, flips: chars.map((char) => flipping && char !== ""), lag: flipping ? lag : 0 };
}

/**
 * Text set on split-flap cells, one character a cell, the signed-out pages' board voice (#73).
 * Assistive tech reads `text` once, as written; the cells are drawn for the eye only.
 *
 * When `text` changes, the cells whose character changed flip into place one after another, as
 * a departure board's do (#75); with `flipIn` every cell with a letter flips in on load, from the
 * server's markup on. The flip animates only the cells' transform and opacity (signedOut.css), and
 * `cells` pads the text with blank cells so a longer or shorter text never moves its neighbours.
 * When the reader prefers reduced motion the text swaps in one step: no cell is marked to flip
 * on a change, and signedOut.css animates no cell, the flip-in's included.
 */
export default function FlapText({
  text,
  className,
  cells = 0,
  flipIn = false,
}: {
  text: string;
  className?: string;
  cells?: number;
  flipIn?: boolean;
}) {
  const chars = cellsOf(text, cells);
  const [face, setFace] = useState<Face>(() => firstFace(text, chars, flipIn));
  let { turn, flips, lag } = face;
  if (face.text !== text) {
    // A new text: mark the cells that change, during render, so the new characters never show still first.
    const before = cellsOf(face.text, cells);
    const still = prefersReducedMotion();
    turn = face.turn + 1;
    flips = chars.map((char, i) => !still && char !== before[i]);
    lag = 0;
    setFace({ text, turn, flips, lag });
  }

  useEffect(() => {
    if (flipIn && !flipInStarted.has(text)) flipInStarted.set(text, Date.now());
  }, [flipIn, text]);

  let order = 0;
  return (
    <span className={className ? `so-flap ${className}` : "so-flap"}>
      <span className="sr-only">{text}</span>
      {chars.map((char, i) =>
        flips[i] ? (
          <span
            key={`${turn}:${i}`}
            className="so-flap-cell"
            data-flip=""
            aria-hidden="true"
            style={{ "--so-flip-delay": `${order++ * FLIP_STAGGER_MS - lag}ms` } as CSSProperties}
          >
            {char}
          </span>
        ) : (
          <span key={i} className="so-flap-cell" aria-hidden="true">
            {char}
          </span>
        )
      )}
    </span>
  );
}
