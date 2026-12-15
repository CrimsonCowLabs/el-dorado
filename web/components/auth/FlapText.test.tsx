// @vitest-environment happy-dom
import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, render } from "@testing-library/react";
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
});
