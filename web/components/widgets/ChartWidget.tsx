"use client";

import { marketSession } from "@crimsoncowlabs/el-dorado-market-calendar";
import { useQuery } from "@tanstack/react-query";
import { useEffect, useMemo, useRef, useState } from "react";
import {
  createChart,
  CandlestickSeries,
  LineSeries,
  HistogramSeries,
  AreaSeries,
  BarSeries,
  type IChartApi,
  type ISeriesApi,
  type SeriesType,
  type UTCTimestamp,
} from "lightweight-charts";
import { fmt, fmtBig, type Candle } from "../../lib/api";
import { chartFreshnessState, type FreshnessState } from "../../lib/chartFreshness";
import { chartTimeOptions } from "../../lib/chartTime";
import { EXT_RANGES, historySessions, priceBarData, shownSessions } from "../../lib/extendedHours";
import { asOfLabel, fetchHistory } from "../../lib/history";
import { INDICATOR_WARMUP_BARS, INDICATORS, windowIndicators, type Indicator } from "../../lib/chartIndicators";
import type { Point } from "../../lib/indicators";
import { applyLiveTick, LIVE_TICK_RANGES, shouldApplyLiveTick } from "../../lib/liveTick";
import { useLivePrice } from "../../lib/useLivePrice";
import { useWidgetSymbol, type WidgetInstance } from "../../store/terminal";

const RANGES = ["1D", "5D", "1M", "6M", "YTD", "1Y", "5Y", "MAX"] as const;
const CHART_TYPES = ["candles", "bars", "line", "area"] as const;

type Range = (typeof RANGES)[number];
type ChartType = (typeof CHART_TYPES)[number];

const ts = (t: number) => t as UTCTimestamp;
const toMap = (pts: Point[]) => new Map(pts.map((p) => [p.time, p.value]));

const INDICATOR_COLOR: Record<string, string> = {
  SMA20: "#ffd966", SMA50: "#4fc3f7", SMA200: "#ba68c8", EMA20: "#ff8a65",
  VWAP: "#80cbc4", RSI: "#ff9900", BOLL: "#ff9900", MACD: "#4fc3f7",
};

export default function ChartWidget({ widget }: { widget: WidgetInstance }) {
  const symbol = useWidgetSymbol(widget);
  const [range, setRange] = useState<Range>("6M");
  const [chartType, setChartType] = useState<ChartType>("candles");
  const [active, setActive] = useState<Set<Indicator>>(new Set(["SMA20"]));
  // EXT (eodgooch/OpenTerminal#216): show extended-hours bars, dimmed, on 1D/5D/1M. Off by default,
  // so the chart and its indicators stay on regular-hours (`core`) bars.
  const [ext, setExt] = useState(false);
  const sessions = historySessions(range, ext);
  // EXT is in effect only on the windows that offer it.
  const showExtended = sessions === "all";
  const [legend, setLegend] = useState<Candle | null>(null);
  const containerRef = useRef<HTMLDivElement>(null);
  const chartRef = useRef<IChartApi | null>(null);
  const priceSeriesRef = useRef<ISeriesApi<SeriesType> | null>(null);
  // Baseline for merging live ticks: the last authoritative candle, extended
  // in place as ticks come in, until the next history refetch replaces it.
  const lastMergedCandleRef = useRef<Candle | null>(null);

  const { data: history, error } = useQuery({
    queryKey: ["history", symbol, range, sessions],
    // Every window asks for warmup bars too (eodgooch/OpenTerminal#224, eodgooch/OpenTerminal#232), and the server
    // decides which windows serve them (MAX doesn't): the indicators are
    // computed over them and the window, while only the window is drawn
    // (and the live tick merges into its last bar).
    queryFn: () => fetchHistory(symbol, range, sessions, INDICATOR_WARMUP_BARS),
    refetchInterval: LIVE_TICK_RANGES.has(range) ? 8_000 : 60_000,
  });
  // The window's bars: everything drawn (candles, volume, the legend) reads these.
  const candles = history?.candles;
  const warmupBars = history?.warmup;
  // Shown while every provider is failing and stored bars are served instead
  // (issue eodgooch/OpenTerminal#162); the next fresh response hides it.
  const asOf = asOfLabel(history);

  // Same fast-polled quote the quote widget uses, shared via the react-query
  // cache — only polled while on an intraday range (1D/5D), where live-ticking applies.
  const { data: liveQuote, error: liveQuoteError, dataUpdatedAt: liveQuoteUpdatedAt } = useLivePrice(
    symbol,
    LIVE_TICK_RANGES.has(range)
  );
  const livePrice = liveQuote?.price ?? null;

  // Ticks once a second purely to re-evaluate freshness (see below) against
  // the current time, so a feed that silently stops updating is caught
  // (shown as "stale") even though nothing else about the component changed.
  const [nowTick, setNowTick] = useState(() => Date.now());
  useEffect(() => {
    if (!LIVE_TICK_RANGES.has(range)) return;
    const t = setInterval(() => setNowTick(Date.now()), 1_000);
    return () => clearInterval(t);
  }, [range]);

  // The Market Sessions the chart is showing: `core`, plus with EXT on each
  // extended session the served bars cover (extendedHours.ts).
  const shown = useMemo(() => shownSessions({ ext: showExtended, candles }), [showExtended, candles]);

  // Freshness indicator state (1D/5D only) — "live" during a shown session with a
  // healthy, recently-updated quote feed; "closed" outside the shown sessions (eodgooch/OpenTerminal#216);
  // "stale" if the feed is erroring or hasn't ticked recently, which is what
  // keeps a dead/rate-limited provider from showing a misleading "LIVE" tag.
  const freshness: FreshnessState | null = chartFreshnessState({
    range,
    equitySession: marketSession(new Date(nowTick)).equity,
    shownSessions: shown,
    quoteHasError: !!liveQuoteError,
    historyHasError: !!error || !!history?.stale,
    lastQuoteUpdatedAt: liveQuoteUpdatedAt || null,
    now: nowTick,
  });
  const freshnessLabel: Record<FreshnessState, { text: string; className: string }> = {
    live: { text: "● LIVE", className: "up" },
    closed: { text: "● CLOSED", className: "down" },
    stale: { text: "● STALE", className: "amber" },
  };

  // Fast time -> candle lookup for the crosshair legend, independent of chart type.
  const byTime = useMemo(() => {
    const m = new Map<number, Candle>();
    for (const c of candles ?? []) m.set(c.time, c);
    return m;
  }, [candles]);

  // Computed once per candles/active change, shared by both the chart overlays
  // below and the hover legend — avoids recomputing the same series twice.
  // Computed over the warmup bars too, but cut to the window (eodgooch/OpenTerminal#224).
  const indicatorData = useMemo(
    () => (candles ? windowIndicators(warmupBars ?? [], candles, active) : null),
    [candles, warmupBars, active]
  );

  const indicatorMaps = useMemo(() => {
    const maps: Record<string, Map<number, number>> = {};
    if (!indicatorData) return maps;
    if (indicatorData.SMA20) maps.SMA20 = toMap(indicatorData.SMA20);
    if (indicatorData.SMA50) maps.SMA50 = toMap(indicatorData.SMA50);
    if (indicatorData.SMA200) maps.SMA200 = toMap(indicatorData.SMA200);
    if (indicatorData.EMA20) maps.EMA20 = toMap(indicatorData.EMA20);
    if (indicatorData.VWAP) maps.VWAP = toMap(indicatorData.VWAP);
    if (indicatorData.RSI) maps.RSI = toMap(indicatorData.RSI);
    if (indicatorData.BOLL) {
      maps.BOLL_U = toMap(indicatorData.BOLL.upper);
      maps.BOLL_M = toMap(indicatorData.BOLL.middle);
      maps.BOLL_L = toMap(indicatorData.BOLL.lower);
    }
    if (indicatorData.MACD) {
      maps.MACD_M = toMap(indicatorData.MACD.macd);
      maps.MACD_S = toMap(indicatorData.MACD.signal);
      maps.MACD_H = toMap(indicatorData.MACD.histogram);
    }
    return maps;
  }, [indicatorData]);

  const indicatorRows = useMemo(() => {
    if (!legend) return [];
    const t = legend.time;
    const get = (key: string) => indicatorMaps[key]?.get(t);
    const rows: Array<{ label: string; value: string; color: string }> = [];
    for (const key of ["SMA20", "SMA50", "SMA200", "EMA20", "VWAP"] as const) {
      const v = get(key);
      if (v !== undefined) rows.push({ label: key, value: fmt(v), color: INDICATOR_COLOR[key] });
    }
    const rsiV = get("RSI");
    if (rsiV !== undefined) rows.push({ label: "RSI", value: fmt(rsiV, 1), color: INDICATOR_COLOR.RSI });
    const bollM = get("BOLL_M");
    if (bollM !== undefined) {
      rows.push({
        label: "BOLL",
        value: `${fmt(get("BOLL_U"))} / ${fmt(bollM)} / ${fmt(get("BOLL_L"))}`,
        color: INDICATOR_COLOR.BOLL,
      });
    }
    const macdM = get("MACD_M");
    if (macdM !== undefined) {
      rows.push({
        label: "MACD",
        value: `${fmt(macdM, 2)} / ${fmt(get("MACD_S"), 2)} / ${fmt(get("MACD_H"), 2)}`,
        color: INDICATOR_COLOR.MACD,
      });
    }
    return rows;
  }, [legend, indicatorMaps]);

  useEffect(() => {
    setLegend(candles && candles.length > 0 ? candles[candles.length - 1] : null);
  }, [candles]);

  useEffect(() => {
    const el = containerRef.current;
    if (!el || !candles || candles.length === 0) return;

    // Times are shown whenever the bars are intraday (1D/5D, and 1M's hourly
    // bars), never for daily UTC-midnight bars such as VIX's (issue eodgooch/OpenTerminal#167).
    const time = chartTimeOptions(candles);
    const chart = createChart(el, {
      layout: { background: { color: "#0a0a0a" }, textColor: "#808080", fontSize: 10, attributionLogo: false },
      grid: { vertLines: { color: "#1a1a1a" }, horzLines: { color: "#1a1a1a" } },
      crosshair: { mode: 0 },
      timeScale: { borderColor: "#262626", ...time.timeScale },
      localization: time.localization,
      rightPriceScale: { borderColor: "#262626" },
      autoSize: true,
      // Mouse-wheel is left free for page scrolling — zoom via drag, pinch, or the range buttons instead.
      handleScroll: { mouseWheel: false, pressedMouseMove: true, horzTouchDrag: true, vertTouchDrag: true },
      handleScale: { mouseWheel: false, pinch: true, axisPressedMouseMove: true },
    });
    chartRef.current = chart;

    const upColor = "#00c853";
    const downColor = "#ff3d3d";

    // With EXT on, bars outside `core` carry dimmed per-bar colours (eodgooch/OpenTerminal#216).
    let priceSeries: ISeriesApi<SeriesType>;
    if (chartType === "candles") {
      priceSeries = chart.addSeries(CandlestickSeries, {
        upColor, downColor, borderUpColor: upColor, borderDownColor: downColor,
        wickUpColor: upColor, wickDownColor: downColor,
      });
      priceSeries.setData(priceBarData(candles, showExtended));
    } else if (chartType === "bars") {
      priceSeries = chart.addSeries(BarSeries, { upColor, downColor });
      // An OHLC bar has a single colour; it takes `color` and ignores the candle-only fields.
      priceSeries.setData(priceBarData(candles, showExtended));
    } else if (chartType === "line") {
      priceSeries = chart.addSeries(LineSeries, { color: "#ff9900", lineWidth: 1 });
      priceSeries.setData(candles.map((c) => ({ time: ts(c.time), value: c.close })));
    } else {
      priceSeries = chart.addSeries(AreaSeries, { lineColor: "#ff9900", topColor: "rgba(255,153,0,0.25)", bottomColor: "rgba(255,153,0,0)" });
      priceSeries.setData(candles.map((c) => ({ time: ts(c.time), value: c.close })));
    }
    priceSeriesRef.current = priceSeries;
    // Reset the live-tick baseline to the fresh authoritative last candle —
    // this is what reconciles any in-progress live ticks with the server data.
    lastMergedCandleRef.current = candles[candles.length - 1] ?? null;

    // volume histogram on its own scale at the bottom of the main pane
    const vol = chart.addSeries(HistogramSeries, { priceScaleId: "vol", priceFormat: { type: "volume" } });
    vol.priceScale().applyOptions({ scaleMargins: { top: 0.85, bottom: 0 } });
    vol.setData(
      candles.map((c) => ({ time: ts(c.time), value: c.volume, color: c.close >= c.open ? "rgba(0,200,83,0.4)" : "rgba(255,61,61,0.4)" }))
    );

    const overlay = (points: Point[], color: string) =>
      chart.addSeries(LineSeries, { color, lineWidth: 1, priceLineVisible: false, lastValueVisible: false })
        .setData(points.map((p) => ({ time: ts(p.time), value: p.value })));

    if (indicatorData?.SMA20) overlay(indicatorData.SMA20, INDICATOR_COLOR.SMA20);
    if (indicatorData?.SMA50) overlay(indicatorData.SMA50, INDICATOR_COLOR.SMA50);
    if (indicatorData?.SMA200) overlay(indicatorData.SMA200, INDICATOR_COLOR.SMA200);
    if (indicatorData?.EMA20) overlay(indicatorData.EMA20, INDICATOR_COLOR.EMA20);
    if (indicatorData?.VWAP) overlay(indicatorData.VWAP, INDICATOR_COLOR.VWAP);
    if (indicatorData?.BOLL) {
      overlay(indicatorData.BOLL.upper, "rgba(255,153,0,0.5)");
      overlay(indicatorData.BOLL.middle, "rgba(255,153,0,0.8)");
      overlay(indicatorData.BOLL.lower, "rgba(255,153,0,0.5)");
    }

    let paneIdx = 1;
    if (indicatorData?.RSI) {
      const s = chart.addSeries(LineSeries, { color: INDICATOR_COLOR.RSI, lineWidth: 1 }, paneIdx++);
      s.setData(indicatorData.RSI.map((p) => ({ time: ts(p.time), value: p.value })));
    }
    if (indicatorData?.MACD) {
      const m = indicatorData.MACD;
      const pane = paneIdx++;
      chart.addSeries(HistogramSeries, { color: "#4fc3f7" }, pane).setData(
        m.histogram.map((p) => ({ time: ts(p.time), value: p.value, color: p.value >= 0 ? "rgba(0,200,83,0.6)" : "rgba(255,61,61,0.6)" }))
      );
      chart.addSeries(LineSeries, { color: "#ff9900", lineWidth: 1 }, pane).setData(
        m.macd.map((p) => ({ time: ts(p.time), value: p.value }))
      );
      chart.addSeries(LineSeries, { color: "#ffffff", lineWidth: 1 }, pane).setData(
        m.signal.map((p) => ({ time: ts(p.time), value: p.value }))
      );
    }

    chart.subscribeCrosshairMove((param) => {
      if (!param.time) {
        setLegend(lastMergedCandleRef.current ?? candles[candles.length - 1]);
        return;
      }
      const hit = byTime.get(param.time as number);
      if (hit) setLegend(hit);
    });

    chart.timeScale().fitContent();
    return () => {
      chart.remove();
      chartRef.current = null;
      priceSeriesRef.current = null;
    };
  }, [candles, chartType, indicatorData, byTime, showExtended]);

  // Lightweight live-tick: merges the fast-polled quote price into the last
  // candle in place via series.update(), without rebuilding the whole chart.
  // Runs only on 1D/5D (useLivePrice is disabled otherwise, so livePrice won't change),
  // and only in `core`: quotes carry the regular-market price only (eodgooch/OpenTerminal#216).
  useEffect(() => {
    const series = priceSeriesRef.current;
    const baseline = lastMergedCandleRef.current;
    const equitySession = marketSession(new Date()).equity;
    if (!shouldApplyLiveTick({ equitySession, range, lastCandle: baseline, price: livePrice })) return;

    const merged = applyLiveTick(baseline as Candle, livePrice as number);
    lastMergedCandleRef.current = merged;

    if (series) {
      if (chartType === "candles" || chartType === "bars") {
        series.update({ time: ts(merged.time), open: merged.open, high: merged.high, low: merged.low, close: merged.close });
      } else {
        series.update({ time: ts(merged.time), value: merged.close });
      }
    }

    // Keep the legend's OHLCV readout live too, but only while it's showing
    // the last candle (default view, or crosshair resting on it) — don't
    // clobber the legend while the user is hovering an earlier candle.
    setLegend((prev) => (prev && prev.time === merged.time ? merged : prev));
  }, [livePrice, range, chartType]);

  const toggleIndicator = (ind: Indicator) =>
    setActive((prev) => {
      const next = new Set(prev);
      if (next.has(ind)) next.delete(ind);
      else next.add(ind);
      return next;
    });

  return (
    <div className="flex flex-col h-full">
      <div className="flex gap-1 p-1 flex-wrap shrink-0">
        {RANGES.map((r) => (
          <button key={r} className={`term-btn ${range === r ? "active" : ""}`} onClick={() => setRange(r)}>
            {r}
          </button>
        ))}
        {EXT_RANGES.has(range) && (
          <button
            className={`term-btn ${ext ? "active" : ""}`}
            onClick={() => setExt((on) => !on)}
            title="Show extended-hours bars (dimmed); indicators then include them"
            aria-pressed={ext}
          >
            EXT
          </button>
        )}
        <span className="w-2" />
        {CHART_TYPES.map((t) => (
          <button key={t} className={`term-btn ${chartType === t ? "active" : ""}`} onClick={() => setChartType(t)}>
            {t.toUpperCase()}
          </button>
        ))}
        <span className="w-2" />
        {INDICATORS.map((ind) => (
          <button key={ind} className={`term-btn ${active.has(ind) ? "active" : ""}`} onClick={() => toggleIndicator(ind)}>
            {ind}
          </button>
        ))}
        {asOf && (
          <span className="amber ml-auto self-center text-[11px] pr-1" title="Every data provider is failing; showing stored bars">
            {asOf}
          </span>
        )}
        {freshness && (
          <span className={`${freshnessLabel[freshness].className} ${asOf ? "" : "ml-auto "}self-center text-[11px] pr-1`}>
            {freshnessLabel[freshness].text}
          </span>
        )}
      </div>
      {error && <div className="p-2 down">Error: {(error as Error).message}</div>}
      {/* An empty window is expected, not an error: YTD before the year's
          first trading bar (eodgooch/OpenTerminal#230). Nothing is drawn, warmup bars included. */}
      {!error && range === "YTD" && candles?.length === 0 && <div className="p-2 dim">No trading yet this year</div>}
      <div className="relative flex-1 min-h-0">
        {legend && (
          <div className="absolute top-1 left-2 z-10 flex flex-col gap-0.5 text-[11px] pointer-events-none bg-[rgba(10,10,10,0.7)] px-2 py-1 rounded max-w-[95%]">
            <div className="flex gap-3">
              <span className="dim">O <span className="text-[var(--text)]">{fmt(legend.open)}</span></span>
              <span className="dim">H <span className="up">{fmt(legend.high)}</span></span>
              <span className="dim">L <span className="down">{fmt(legend.low)}</span></span>
              <span className="dim">C <span className={legend.close >= legend.open ? "up" : "down"}>{fmt(legend.close)}</span></span>
              <span className="dim">Vol <span className="text-[var(--text)]">{fmtBig(legend.volume)}</span></span>
            </div>
            {indicatorRows.length > 0 && (
              <div className="flex gap-3 flex-wrap">
                {indicatorRows.map((r) => (
                  <span key={r.label} className="dim">
                    {r.label} <span style={{ color: r.color }}>{r.value}</span>
                  </span>
                ))}
              </div>
            )}
          </div>
        )}
        <div ref={containerRef} className="w-full h-full" />
      </div>
    </div>
  );
}
