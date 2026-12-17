// @vitest-environment happy-dom
import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import type { HistoryPoint, ValuationRange } from "../../lib/valuationHistory";
import { ValuationChart } from "./ValuationChart";

// #100, the signature move of #95: the chart's label and readout flip character by character when
// what it charts or its range changes. With reduced motion they swap in one step. Hovering, and a
// first load, flip nothing.

const point = (date: string, value: number): HistoryPoint => ({ date, value, backfilled: false });
const balance = [point("2026-12-01", 3000), point("2026-12-04", 3300)];
const roth = [point("2026-12-01", 1000), point("2026-12-04", 800)];

function prefersReducedMotion(reduce: boolean) {
  vi.stubGlobal(
    "matchMedia",
    (query: string) => ({ matches: reduce && query.includes("prefers-reduced-motion: reduce"), media: query }) as MediaQueryList
  );
}

function chart(label: string, points: HistoryPoint[], range: ValuationRange = "1Y", loading = false) {
  return <ValuationChart label={label} points={points} change={null} range={range} onRange={() => {}} loading={loading} />;
}

/** Whether any character of the element flips. */
const flips = (testId: string) => screen.getByTestId(testId).querySelectorAll("[data-flip]").length > 0;
/** What the element reads, once: its flipping characters are drawn for the eye only. */
const reads = (testId: string) => {
  const el = screen.getByTestId(testId);
  return el.querySelector(".sr-only")?.textContent ?? el.textContent;
};

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

describe("ValuationChart's flip (#100)", () => {
  it("flips nothing on its first load", () => {
    prefersReducedMotion(false);
    const { rerender } = render(chart("Balance", [], "1Y", true));
    rerender(chart("Balance", balance));
    expect(reads("valuation-chart-label")).toBe("BALANCE");
    expect(flips("valuation-chart-label")).toBe(false);
    expect(flips("valuation-chart-readout")).toBe(false);
  });

  it("flips its label and readout when what it charts changes", () => {
    prefersReducedMotion(false);
    const { rerender } = render(chart("Balance", balance));
    rerender(chart("My Roth", roth));
    expect(reads("valuation-chart-label")).toBe("MY ROTH");
    expect(reads("valuation-chart-readout")).toMatch(/^\$800\.00/);
    expect(flips("valuation-chart-label")).toBe(true);
    expect(flips("valuation-chart-readout")).toBe(true);
  });

  it("flips them when the range changes, once the new range's series has loaded", () => {
    prefersReducedMotion(false);
    const { rerender } = render(chart("Balance", balance, "1Y"));
    rerender(chart("Balance", [], "YTD", true));
    expect(flips("valuation-chart-label")).toBe(false);
    rerender(chart("Balance", balance, "YTD"));
    expect(flips("valuation-chart-label")).toBe(true);
    expect(flips("valuation-chart-readout")).toBe(true);
    expect(reads("valuation-chart-readout")).toMatch(/^\$3,300\.00/);
  });

  it("swaps them in one step when the reader prefers reduced motion", () => {
    prefersReducedMotion(true);
    const { rerender } = render(chart("Balance", balance));
    rerender(chart("My Roth", roth));
    expect(screen.getByTestId("valuation-chart-label").textContent).toBe("MY ROTH");
    expect(flips("valuation-chart-label")).toBe(false);
    expect(flips("valuation-chart-readout")).toBe(false);
  });

  it("reads out a hovered day without flipping", () => {
    prefersReducedMotion(false);
    render(chart("Balance", balance));
    const svg = screen.getByRole("img");
    svg.getBoundingClientRect = () => ({ left: 0, width: 640, top: 0, height: 160, right: 640, bottom: 160, x: 0, y: 0, toJSON: () => {} });
    fireEvent.mouseMove(svg, { clientX: 0 });
    expect(reads("valuation-chart-readout")).toMatch(/^\$3,000\.00/);
    expect(flips("valuation-chart-readout")).toBe(false);
    fireEvent.mouseLeave(svg);
    expect(reads("valuation-chart-readout")).toMatch(/^\$3,300\.00/);
    expect(flips("valuation-chart-readout")).toBe(false);
  });
});

// #103: the day a Portfolio's first Positions Import landed is marked, since the series jumps there.
describe("ValuationChart's marks (#103)", () => {
  it("labels a marked day inside the range, and not one outside it", () => {
    prefersReducedMotion(true);
    render(
      <ValuationChart
        label="Balance"
        points={balance}
        change={null}
        range="1Y"
        onRange={() => {}}
        loading={false}
        marks={[
          { portfolioId: 7, date: "2026-12-03", label: "Fidelity Rollover IRA added" },
          { portfolioId: 8, date: "2026-11-02", label: "Old added" },
        ]}
      />
    );
    expect(screen.getAllByTestId("valuation-chart-mark").map((m) => m.textContent)).toEqual(["Fidelity Rollover IRA added"]);
  });
});

// #110: the change over the range is the server's, the same the AI reports, not worked out here.
describe("ValuationChart's change", () => {
  it("says the change it is given, and none when it is given none", () => {
    prefersReducedMotion(true);
    const { rerender } = render(<ValuationChart label="Balance" points={balance} change={{ change: 960, percent: 32 }} range="1Y" onRange={() => {}} loading={false} />);
    expect(screen.getByTestId("valuation-chart-change").textContent).toBe("+$960.00 ▲ (+32.00%)");
    rerender(<ValuationChart label="Balance" points={balance} change={null} range="1Y" onRange={() => {}} loading={false} />);
    expect(screen.queryByTestId("valuation-chart-change")).toBeNull();
  });
});
