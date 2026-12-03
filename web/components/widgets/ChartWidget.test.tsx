import { afterEach, describe, expect, it, vi } from "vitest";
import { renderToStaticMarkup } from "react-dom/server";
import ChartWidget from "./ChartWidget";
import * as indicators from "../../lib/indicators";
import { asOfLabel, type HistoryResponse } from "../../lib/history";
import type { WidgetInstance } from "../../store/terminal";

// Issue #162: when every provider fails, the server serves stored Price Bars
// and flags them stale; the chart then shows an "as of" label beside its
// freshness indicator, and hides it once a fresh response arrives. Rendered
// with renderToStaticMarkup like CongressTradesWidget.test.tsx (no DOM here):
// effects don't run, so lightweight-charts is never drawn, but everything the
// render itself computes (the label, the indicator series) is observable.

vi.mock("../../store/terminal", () => ({
  useWidgetSymbol: () => "AAPL",
}));

vi.mock("../../lib/useLivePrice", () => ({
  useLivePrice: () => ({ data: undefined, error: null, dataUpdatedAt: 0 }),
}));

const useQueryMock = vi.fn();
vi.mock("@tanstack/react-query", () => ({
  useQuery: (...args: unknown[]) => useQueryMock(...args),
}));

vi.mock("../../lib/indicators", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../../lib/indicators")>();
  return { ...actual, sma: vi.fn(actual.sma) };
});

const widget: WidgetInstance = { id: "w-chart", type: "chart", linked: true };

const DAY = 86_400;
const storedBars = Array.from({ length: 60 }, (_, i) => {
  const close = 100 + Math.sin(i / 3) * 5;
  return { time: 1_780_000_000 + i * DAY, open: close - 1, high: close + 2, low: close - 2, close, volume: 1000 };
});
const AS_OF = Date.UTC(2026, 11, 3, 14, 50);

function render(history: HistoryResponse | undefined, error: unknown = null) {
  useQueryMock.mockReturnValue({ data: history, error });
  return renderToStaticMarkup(<ChartWidget widget={widget} />);
}

afterEach(() => {
  vi.clearAllMocks();
});

describe("ChartWidget as-of label", () => {
  const label = asOfLabel({ asOf: AS_OF, stale: true })!;

  it("shows when the served bars are stale", () => {
    const html = render({ candles: storedBars, asOf: AS_OF, stale: true });

    expect(label).toMatch(/^AS OF /);
    expect(html).toContain(label);
    expect(html).not.toContain("Error:");
  });

  it("hides once fresh data arrives", () => {
    render({ candles: storedBars, asOf: AS_OF, stale: true });
    const html = render({ candles: storedBars, asOf: AS_OF + 60_000, stale: false });

    expect(html).not.toContain("AS OF");
  });

  it("is not shown while there is no history yet, or on an error", () => {
    expect(render(undefined)).not.toContain("AS OF");
    expect(render(undefined, new Error("All data providers are temporarily unavailable."))).toContain(
      "Error: All data providers are temporarily unavailable."
    );
  });

  it("computes the active indicator on the stored bars", () => {
    render({ candles: storedBars, asOf: AS_OF, stale: true });

    expect(indicators.sma).toHaveBeenCalledWith(storedBars, 20);
    const values = vi.mocked(indicators.sma).mock.results[0].value as indicators.Point[];
    expect(values.length).toBe(storedBars.length - 19);
    expect(values.every((p) => Number.isFinite(p.value))).toBe(true);
  });
});
