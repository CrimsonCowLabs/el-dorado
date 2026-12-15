"use client";

import { useEffect, useState, type CSSProperties } from "react";

/** How far apart neighbouring cells start their flip. */
const FLIP_STAGGER_MS = 55;
/** One cell's flip; signedOut.css reads it as --so-flip-ms. */
const FLIP_MS = 300;

/**
 * When each text set to flip in first did so on this page load (client only, written after
 * mount). The sign-in page swaps its panel under the same wordmark, which remounts it: a flip-in
 * still running carries on from about where it was, and one that has finished stays still.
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
  /** The `flipOn` the face was drawn for: its turning true flips every lettered cell. */
  cue: boolean;
  /** Counts the flips, so a cell that flips again restarts its flip. */
  turn: number;
  /** Which cells flip into place this turn. */
  flips: boolean[];
  /** How far into this turn's flip the cells already are, in ms: a flip-in carried on after a remount. */
  lag: number;
}

/** The first face: still, or flipping in (from about where an earlier mount's flip-in has got to). */
function firstFace(text: string, chars: string[], flipIn: boolean, cue: boolean): Face {
  const started = flipIn ? flipInStarted.get(text) : undefined;
  const lag = started === undefined ? 0 : Date.now() - started;
  const letters = chars.filter((char) => char !== "").length;
  const flipping = flipIn && lag < (letters - 1) * FLIP_STAGGER_MS + FLIP_MS;
  return { text, cue, turn: 0, flips: chars.map((char) => flipping && char !== ""), lag: flipping ? lag : 0 };
}

/**
 * The face after `text` or `cue` changed: the cells whose character changed flip, or with `cue`
 * turning true every lettered cell does; with reduced motion none do. `cue` turning false alone
 * leaves the face as it was.
 */
function nextFace(face: Face, text: string, chars: string[], cells: number, cue: boolean): Face {
  const cued = cue && !face.cue;
  if (text === face.text && !cued) return { ...face, cue };
  const before = cellsOf(face.text, cells);
  const reduceMotion = prefersReducedMotion();
  return {
    text,
    cue,
    turn: face.turn + 1,
    flips: chars.map((char, i) => !reduceMotion && (char !== before[i] || (cued && char !== ""))),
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
 * only the cells' transform and opacity (signedOut.css), and `cells` pads the text with blank
 * cells so a longer or shorter text never moves its neighbours. When the reader prefers reduced
 * motion the text swaps in one step: no cell is marked to flip on a change, and signedOut.css
 * animates no cell, the flip-in's included.
 */
export default function FlapText({
  text,
  className,
  cells = 0,
  flipIn = false,
  flipOn = false,
}: {
  text: string;
  className?: string;
  cells?: number;
  flipIn?: boolean;
  flipOn?: boolean;
}) {
  const chars = cellsOf(text, cells);
  const [drawn, setFace] = useState<Face>(() => firstFace(text, chars, flipIn, flipOn));
  let face = drawn;
  if (face.text !== text || face.cue !== flipOn) {
    // Derived during render, so the new characters never show still for a frame first.
    face = nextFace(face, text, chars, cells, flipOn);
    setFace(face);
  }

  useEffect(() => {
    if (flipIn && !flipInStarted.has(text)) flipInStarted.set(text, Date.now());
  }, [flipIn, text]);

  let stagger = 0;
  return (
    <span className={className ? `so-flap ${className}` : "so-flap"}>
      <span className="sr-only">{text}</span>
      {chars.map((char, i) => {
        const flip = face.flips[i];
        const timing = flip && { "--so-flip-delay": `${stagger++ * FLIP_STAGGER_MS - face.lag}ms`, "--so-flip-ms": `${FLIP_MS}ms` };
        return (
          <span
            key={flip ? `${face.turn}:${i}` : i}
            className="so-flap-cell"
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
