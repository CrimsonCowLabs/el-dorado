// @vitest-environment happy-dom
import { afterEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, render } from "@testing-library/react";
import { renderToStaticMarkup } from "react-dom/server";
import FlapText from "./FlapText";

// #75: board text changes by flipping character by character, as a departure board does. The
// flip is the cells' (aria-hidden) business; assistive tech reads the whole text once.

const cells = (container: HTMLElement) => [...container.querySelectorAll<HTMLElement>(".so-flap-cell")];
const flipping = (container: HTMLElement) => cells(container).map((cell) => cell.hasAttribute("data-flip"));

function prefersReducedMotion(reduce: boolean) {
  vi.stubGlobal(
    "matchMedia",
    (query: string) => ({ matches: reduce && query.includes("prefers-reduced-motion: reduce"), media: query }) as MediaQueryList
  );
}

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

describe("FlapText", () => {
  it("draws still cells on first render, unless asked to flip in", () => {
    const { container } = render(<FlapText text="Core" />);
    expect(flipping(container)).toEqual([false, false, false, false]);
  });

  it("flips the cells whose character changed, one after another, when the text changes", () => {
    prefersReducedMotion(false);
    const { container, rerender } = render(<FlapText text="OPEN" cells={6} />);
    rerender(<FlapText text="CLOSED" cells={6} />);
    expect(cells(container).map((cell) => cell.textContent)).toEqual(["C", "L", "O", "S", "E", "D"]);
    expect(flipping(container)).toEqual([true, true, true, true, true, true]);
    expect(cells(container).map((cell) => cell.style.getPropertyValue("--so-flip-delay"))).toEqual(["0ms", "55ms", "110ms", "165ms", "220ms", "275ms"]);

    rerender(<FlapText text="CLOSER" cells={6} />);
    expect(flipping(container)).toEqual([false, false, false, false, false, true]);
    expect(cells(container)[5].style.getPropertyValue("--so-flip-delay")).toBe("0ms");
  });

  it("pads to a fixed number of cells, so a change never moves what sits beside it", () => {
    const { container } = render(<FlapText text="OPEN" cells={6} />);
    expect(cells(container).map((cell) => cell.textContent)).toEqual(["O", "P", "E", "N", "", ""]);
  });

  it("swaps the text in one step, flipping nothing, when the reader prefers reduced motion", () => {
    prefersReducedMotion(true);
    const { container, rerender } = render(<FlapText text="NEXT" cells={6} />);
    rerender(<FlapText text="OPEN" cells={6} />);
    expect(cells(container).map((cell) => cell.textContent)).toEqual(["O", "P", "E", "N", "", ""]);
    expect(flipping(container)).toEqual([false, false, false, false, false, false]);
  });

  it("reads the whole text once to assistive tech and hides every animated cell", () => {
    prefersReducedMotion(false);
    const { container, rerender } = render(<FlapText text="Core" />);
    rerender(<FlapText text="Late" />);
    expect(container.querySelector(".sr-only")?.textContent).toBe("Late");
    expect(cells(container).every((cell) => cell.getAttribute("aria-hidden") === "true")).toBe(true);
  });

  it("flips in from the server's markup on load, skipping the blank cells", () => {
    const html = renderToStaticMarkup(<FlapText text="El Dorado" flipIn />);
    const flags = [...html.matchAll(/<span class="so-flap-cell"( data-flip="")?/g)].map((m) => Boolean(m[1]));
    expect(flags).toEqual([true, true, false, true, true, true, true, true, true]);
  });

  // The sign-in page swaps its panel (loading, passkey, password) under the same wordmark, which
  // remounts it: the flip-in carries on where it was rather than starting over, and once it has
  // finished the wordmark stays still.
  it("carries a flip-in on across a remount, and stays still after it has finished", () => {
    vi.useFakeTimers();
    try {
      const first = render(<FlapText text="Remounted" flipIn />);
      expect(flipping(first.container).every(Boolean)).toBe(true);
      first.unmount();

      vi.advanceTimersByTime(100);
      const again = render(<FlapText text="Remounted" flipIn />);
      expect(flipping(again.container).every(Boolean)).toBe(true);
      expect(cells(again.container).map((cell) => cell.style.getPropertyValue("--so-flip-delay")).slice(0, 3)).toEqual(["-100ms", "-45ms", "10ms"]);
      again.unmount();

      vi.advanceTimersByTime(2_000);
      const later = render(<FlapText text="Remounted" flipIn />);
      expect(flipping(later.container).some(Boolean)).toBe(false);
    } finally {
      vi.useRealTimers();
    }
  });

  // #87: a Settings row's value flips when it is saved, even to the same text, and keeps the
  // reading face and case of a value someone typed (a model name, a base URL).
  describe("flipTurn", () => {
    it("flips every lettered cell each time it changes, whether or not the text did", () => {
      prefersReducedMotion(false);
      const { container, rerender } = render(<FlapText text="set" flipTurn={0} />);
      expect(flipping(container)).toEqual([false, false, false]);
      rerender(<FlapText text="set" flipTurn={1} />);
      expect(flipping(container)).toEqual([true, true, true]);
      rerender(<FlapText text="set" flipTurn={1} />);
      expect(flipping(container)).toEqual([true, true, true]);
      rerender(<FlapText text="sat" flipTurn={2} />);
      expect(cells(container).map((cell) => cell.textContent)).toEqual(["S", "A", "T"]);
      expect(flipping(container)).toEqual([true, true, true]);
    });

    it("swaps in one step on a turn when the reader prefers reduced motion", () => {
      prefersReducedMotion(true);
      const { container, rerender } = render(<FlapText text="off" flipTurn={0} />);
      rerender(<FlapText text="on" flipTurn={1} />);
      expect(cells(container).map((cell) => cell.textContent)).toEqual(["O", "N"]);
      expect(flipping(container)).toEqual([false, false]);
    });
  });

  // #100: the Accounts chart's readout flips when what it charts changes, not as a hovered day's
  // value replaces it.
  it("with onTurnOnly, swaps a new text in still and flips only on a turn", () => {
    prefersReducedMotion(false);
    const { container, rerender } = render(<FlapText text="ONE" flipTurn={0} onTurnOnly />);
    rerender(<FlapText text="TWO" flipTurn={0} onTurnOnly />);
    expect(cells(container).map((cell) => cell.textContent)).toEqual(["T", "W", "O"]);
    expect(flipping(container)).toEqual([false, false, false]);
    rerender(<FlapText text="SIX" flipTurn={1} onTurnOnly />);
    expect(flipping(container)).toEqual([true, true, true]);
  });

  describe("plain", () => {
    const chars = (container: HTMLElement) => [...container.querySelectorAll<HTMLElement>(".so-flip-char")];

    it("is the text itself, as written, while it isn't flipping", () => {
      const { container } = render(<FlapText text="Ollama · llama3" plain />);
      const span = container.firstElementChild!;
      expect(span.classList.contains("so-flap")).toBe(false);
      expect(span.classList.contains("so-flip-text")).toBe(true);
      expect(cells(container)).toEqual([]);
      expect(chars(container)).toEqual([]);
      expect(span.textContent).toBe("Ollama · llama3");
    });

    it("flips its characters on a turn, keeping their case, spaces left still", () => {
      prefersReducedMotion(false);
      const { container, rerender } = render(<FlapText text="a B" plain flipTurn={0} />);
      rerender(<FlapText text="a B" plain flipTurn={1} />);
      expect(chars(container).map((c) => c.textContent)).toEqual(["a", " ", "B"]);
      expect(chars(container).map((c) => c.hasAttribute("data-flip"))).toEqual([true, false, true]);
      expect(container.querySelector(".sr-only")?.textContent).toBe("a B");
      expect(chars(container).every((c) => c.getAttribute("aria-hidden") === "true")).toBe(true);
    });

    it("is one run of text again once its flip is over", () => {
      vi.useFakeTimers();
      try {
        prefersReducedMotion(false);
        const { container, rerender } = render(<FlapText text="off" plain flipTurn={0} />);
        rerender(<FlapText text="on" plain flipTurn={1} />);
        expect(chars(container)).toHaveLength(2);
        act(() => vi.advanceTimersByTime(55 + 300));
        expect(chars(container)).toEqual([]);
        expect(container.firstElementChild!.textContent).toBe("on");
      } finally {
        vi.useRealTimers();
      }
    });
  });
});
