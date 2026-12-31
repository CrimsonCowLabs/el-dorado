"use client";

import "../board/board.css";
import "./chartWidget.css";
import { marketSession } from "@crimsoncowlabs/el-dorado-market-calendar";
import { keepPreviousData, useQueries, useQuery, useQueryClient } from "@tanstack/react-query";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  createChart,
  CandlestickSeries,
  LineSeries,
  HistogramSeries,
  AreaSeries,
  BarSeries,
  BaselineSeries,
  LineStyle,
  LineType,
  type IChartApi,
  type IPriceLine,
  type ISeriesApi,
  type LogicalRange as ChartLogicalRange,
  type SeriesType,
  type UTCTimestamp,
} from "lightweight-charts";
import { fmt, fmtBig, type Candle } from "../../lib/api";
import { alignCloses, baseClose, baseIndex, compareColor, comparisonLine, formatPercent, MAX_COMPARED, percentFrom } from "../../lib/chartCompare";
import { chartFreshnessState, type FreshnessState } from "../../lib/chartFreshness";
import { MARKER_TOLERANCE, markerAt, MAX_SHOWN_EVENTS, placeOverlayEvents, type MarkerSpot, type OverlayEvents } from "../../lib/chartOverlays";
import { fetchChartOverlays, fetchOverlayEvents, fetchOverlayLevels, type ChartOverlayEvent, type ChartOverlayLevels } from "../../lib/chartOverlaysApi";
import { drawnLevels, mergeLevels, type OverlayDrawnLevels } from "../../lib/chartLevels";
import { optionChainSourceName } from "../../lib/optionChainSource";
import DelayedTag from "../DelayedTag";
import {
  barsFingerprint,
  calculationBars,
  calculationWait,
  fillStyle,
  indicatorLabel,
  indicatorLineChoices,
  indicatorSpecs,
  lookbackSpecs,
  paneOf,
  MAX_WARMUP_BARS,
  mostBarsAhead,
  outputStyle,
  shownIndicators,
  valuesByCopy,
  type CopyValues,
  type ShownIndicator,
} from "../../lib/chartIndicators";
import {
  atLatest,
  carriedRange,
  chartBars,
  nearFirstBar,
  needsOlderFor,
  NO_OLDER_BARS,
  OLDER_PAGE_BARS,
  oldestLoaded,
  pickedViewOf,
  presetRange,
  rangeOf,
  shownIntervalLabel,
  spanOf,
  viewOf,
  withoutRoomAhead,
  withRoomAhead,
  type LogicalRange,
  type OlderBars,
} from "../../lib/chartSeries";
import {
  activePreset,
  addCompare,
  addIndicator,
  BAR_INTERVALS,
  isCustomInterval,
  MAX_PROFILE_ROWS,
  MIN_PROFILE_ROWS,
  volumeProfileRows,
  CHART_WINDOWS,
  pickInterval,
  pickPreset,
  readChartState,
  removeCompare,
  removeIndicator,
  requestedInterval,
  overlaySettings,
  setOverlayChoice,
  toggleOverlay,
  toggleOverlayPart,
  updateIndicator,
  WINDOW_INTERVAL,
  type ChartState,
  type ChartType,
  type ChartView,
} from "../../lib/chartState";
import {
  playReplay,
  REPLAY_OFF,
  REPLAY_SPEEDS,
  replayedCount,
  replayedEvents,
  replayRange,
  replayReducer,
  type Replay,
  type ReplayAction,
  type ReplaySpeed,
} from "../../lib/chartReplay";
import { chartTimeOptions, hasIntradayBars } from "../../lib/chartTime";
import { chartCsv, chartCsvFileName } from "../../lib/chartCsv";
import { BAR_INTERVAL_RULE, parseBarInterval } from "../../lib/barInterval";
import { entryBeforeBars, placeTrades, tradeMarker, tradeRange, useBacktestChart } from "../../lib/backtestChart";
import { CANVAS } from "../../lib/chartCanvas";
import { CHART_TYPE_LABEL, CHART_TYPES, DOWN, HIGH_LOW, heikinAshi, LINE_COLOR, nextHeikinAshi, priceSeriesData, UP } from "../../lib/chartTypes";
import { useDrawingsStore } from "../../lib/drawingsStore";
import { EXT_RANGES, historySessions, shownSessions } from "../../lib/extendedHours";
import { asOfLabel, fetchBarsBefore, fetchHistory, HistoryError, NO_INTERVAL_BARS_CODE } from "../../lib/history";
import { calculateIndicators, fetchIndicators, fetchLookback } from "../../lib/indicatorsApi";
import { barForTime, barSpacing, chartLinkBus, linkSync, widgetLink } from "../../lib/linkGroups";
import { applyLiveTick, shouldApplyLiveTick, ticksLive } from "../../lib/liveTick";
import { isSpreadSymbol } from "../../lib/symbol";
import { useLivePrice } from "../../lib/useLivePrice";
import { visibleBars, volumeProfile } from "../../lib/volumeProfile";
import { TPO_WARMUP_BARS, TPO_WINDOW, tpoPlacements, tpoProfiles } from "../../lib/tpo";
import { useTerminal, useWidgetSymbol, type WidgetInstance } from "../../store/terminal";
import { activeLineAlerts, alertsOnDrawing, canCarryAlert, chartAlertLines, PRICE_ALERTS_QUERY_KEY, roundAlertPrice } from "../../lib/priceAlerts";
import { useSymbolAlerts } from "../alerts/usePriceAlerts";
import ChartAlertsMenu, { ChartPriceMenu, type AlertRequest } from "./ChartAlertsMenu";
import ChartDrawingMenu from "./ChartDrawingMenu";
import ChartDrawingsToolbar from "./ChartDrawingsToolbar";
import { ColumnsSeries, HighLowSeries, VolumeCandlesSeries } from "./chartCustomSeries";
import { FillLayer } from "./chartFillLayer";
import ChartIndicatorsDialog from "./ChartIndicatorsDialog";
import { LevelsLayer } from "./chartLevelsLayer";
import { OverlayLayer } from "./chartOverlayLayer";
import { TradesLayer } from "./chartTradesLayer";
import ChartOverlaysMenu from "./ChartOverlaysMenu";
import { ProfileLayer } from "./chartProfileLayer";
import { TpoLayer } from "./chartTpoLayer";
import { BrokerLinesLayer } from "./chartBrokerLinesLayer";
import { useBrokerLines } from "./useBrokerLines";
import { ChartOrderItems, ChartOrderReplace, ChartOrderTicket, ChartReplaceAnswer, lineGoneNotice, useLineReplaceGuard } from "./ChartOrderTicket";
import { useOrderLineDrag } from "./useOrderLineDrag";
import { draggedForm, movedLine, type BrokerLine } from "../../lib/chartBrokerLines";
import { replaceFormFor, type OpenOrder } from "../../lib/openOrders";
import { offeredChoices } from "../../lib/orderTicket";
import type { OrderResult } from "./OpenOrdersWidget";
import { chartTicketForm, chartTradable } from "../../lib/chartOrders";
import type { OrderTicketForm } from "../../lib/orderTicket";
import ChartSymbolSearch from "./ChartSymbolSearch";
import { useChartDrawings } from "./useChartDrawings";
import { useComparedBars } from "./useComparedBars";

const ts = (t: number) => t as UTCTimestamp;

/** The price series' own price format (lightweight-charts' default), put back when the last
 * compared symbol goes (#168). */
const PRICE_FORMAT = { type: "price", precision: 2, minMove: 0.01 } as const;

/** How long after the last pan or zoom the view is saved to the Workspace. */
const SAVE_VIEW_MS = 500;
/** How long after the User's last drag, pinch or wheel their driving of the view lapses
 * (kinetic scrolling after a touch flick included). */
const DRIVE_LAPSE_MS = 1_500;
/** How long a failed scroll-back waits before it is tried again. */
const OLDER_RETRY_MS = 10_000;

/** The lightweight-charts series one chart draws, rebuilt when its chart type or Indicators change. */
type SeriesSet = {
  key: string;
  price: ISeriesApi<SeriesType>;
  setBars: (drawn: Candle[], dimExtended: boolean) => void;
  /** The drawn bars with the last one as the live quote has moved it: only that bar is drawn again. */
  tick: (drawn: Candle[]) => void;
  /** The view moved: a baseline chart's base is the close of the first bar in view. */
  setView: (range: LogicalRange | null) => void;
  /** Each copy's values, by its bars' times, drawn at the drawn bars that have one; none clears them. */
  setIndicators: (drawn: Candle[], values: ReadonlyMap<string, CopyValues> | null) => void;
  /** The pane ids, in pane order: `price`, then each pane Indicator copy's id. */
  panes: string[];
  remove: () => void;
};

const CANDLE_OPTIONS = { upColor: UP, downColor: DOWN, borderUpColor: UP, borderDownColor: DOWN, wickUpColor: UP, wickDownColor: DOWN };

/** The types whose series' own last value is hidden for a price line at the real last close. */
const OWN_LAST_CLOSE: ReadonlySet<ChartType> = new Set(["heikinAshi", "hollow"]);

/** The series each chart type draws the price with (#169). */
const PRICE_SERIES: Record<ChartType, (chart: IChartApi) => ISeriesApi<SeriesType>> = {
  candles: (chart) => chart.addSeries(CandlestickSeries, CANDLE_OPTIONS),
  // Each hollow candle's colours are its own (chartTypes.ts).
  hollow: (chart) => chart.addSeries(CandlestickSeries, { ...CANDLE_OPTIONS, lastValueVisible: false, priceLineVisible: false }),
  heikinAshi: (chart) => chart.addSeries(CandlestickSeries, { ...CANDLE_OPTIONS, lastValueVisible: false, priceLineVisible: false }),
  // An OHLC bar has a single colour; it takes `color` and ignores the candle-only fields.
  bars: (chart) => chart.addSeries(BarSeries, { upColor: UP, downColor: DOWN }),
  line: (chart) => chart.addSeries(LineSeries, { color: LINE_COLOR, lineWidth: 1 }),
  step: (chart) => chart.addSeries(LineSeries, { color: LINE_COLOR, lineWidth: 1, lineType: LineType.WithSteps }),
  area: (chart) =>
    chart.addSeries(AreaSeries, { lineColor: LINE_COLOR, topColor: "rgba(255,153,0,0.25)", bottomColor: "rgba(255,153,0,0)" }),
  // Green above the close of the first bar in view and red below it (setView moves the base).
  baseline: (chart) =>
    chart.addSeries(BaselineSeries, {
      baseValue: { type: "price", price: 0 },
      lineWidth: 1,
      topLineColor: UP,
      topFillColor1: "rgba(0,200,83,0.25)",
      topFillColor2: "rgba(0,200,83,0.04)",
      bottomLineColor: DOWN,
      bottomFillColor1: "rgba(255,61,61,0.04)",
      bottomFillColor2: "rgba(255,61,61,0.25)",
    }),
  highLow: (chart) => chart.addCustomSeries(new HighLowSeries(), { color: HIGH_LOW }),
  columns: (chart) => chart.addCustomSeries(new ColumnsSeries(), { color: LINE_COLOR }),
  // Each candle's colours are its own (chartTypes.ts), and its width its volume's (#212).
  volumeCandles: (chart) => chart.addCustomSeries(new VolumeCandlesSeries(), { color: UP }),
};

function buildSeries(chart: IChartApi, chartType: ChartType, shown: readonly ShownIndicator[], key: string): SeriesSet {
  const created: ISeriesApi<SeriesType>[] = [];
  const add = <T extends SeriesType>(s: ISeriesApi<T>) => {
    created.push(s as unknown as ISeriesApi<SeriesType>);
    return s;
  };
  // The price series, as its chart type draws the bars (#169); chartTypes.ts works out its data.
  const price = add(PRICE_SERIES[chartType](chart));
  // Heikin Ashi's own last close isn't a price, and a hollow candle's empty body would colour the
  // label clear: the scale's label and line are the real last close, coloured by it against the one before.
  let lastClose: IPriceLine | null = null;
  const showLastClose = (drawn: Candle[]) => {
    const bar = drawn[drawn.length - 1];
    if (!OWN_LAST_CLOSE.has(chartType) || !bar) return;
    const up = bar.close >= (drawn[drawn.length - 2]?.close ?? bar.open);
    const options = { price: bar.close, color: up ? UP : DOWN, lineWidth: 1 as const, lineStyle: LineStyle.Dotted, axisLabelVisible: true, title: "" };
    if (lastClose) lastClose.applyOptions(options);
    else lastClose = price.createPriceLine(options);
  };
  let shownBars: Candle[] = [];
  let dim = false;

  // volume histogram on its own scale at the bottom of the main pane
  const vol = add(chart.addSeries(HistogramSeries, { priceScaleId: "vol", priceFormat: { type: "volume" } }));
  vol.priceScale().applyOptions({ scaleMargins: { top: 0.85, bottom: 0 } });

  // Each copy's outputs (#162): over the price in the price pane, or in a pane of the copy's own;
  // one over the price calculated from a copy in a pane (#209, an SMA of the RSI) in that pane.
  const panes = ["price", ...shown.filter((s) => s.info.placement === "pane").map((s) => s.copy.id)];
  const setters: Array<(drawn: Candle[], values: ReadonlyMap<string, CopyValues>) => void> = [];
  // Added a pane at a time, in order: lightweight-charts makes a pane only after the last one.
  const paneIndex = (s: ShownIndicator) => Math.max(0, panes.indexOf(paneOf(s)));
  for (const s of [...shown].sort((a, b) => paneIndex(a) - paneIndex(b))) {
    const { copy, info } = s;
    const pane = paneIndex(s);
    const lines = new Map<string, ISeriesApi<SeriesType>>();
    // The times a copy draws at: the drawn bars', then any past the last bar (#163).
    // The times past the last bar only: values calculated a bar or more behind (a replay step or a
    // new live bar before its calculation is answered) have times ahead that are drawn bars now,
    // whose values are still drawn at them, and lightweight-charts takes each time once.
    const timesOf = (drawn: Candle[], v: { ahead: number[] }) => {
      const last = drawn.at(-1)?.time ?? Number.NEGATIVE_INFINITY;
      return [...drawn.map((c) => c.time), ...v.ahead.filter((t) => t > last)];
    };
    for (const output of info.outputs) {
      const style = outputStyle(copy, output);
      const valuesOf = (values: ReadonlyMap<string, CopyValues>) => {
        const v = values.get(copy.id);
        return v && "outputs" in v ? { byTime: v.outputs[output.key], ahead: v.ahead } : undefined;
      };
      if (output.kind === "histogram") {
        const h = add(chart.addSeries(HistogramSeries, { color: style.color, priceLineVisible: false, lastValueVisible: false }, pane));
        setters.push((drawn, values) => {
          const byTime = valuesOf(values)?.byTime;
          h.setData(
            byTime
              ? drawn.flatMap((c) => {
                  const value = byTime.get(c.time);
                  return value === undefined ? [] : [{ time: ts(c.time), value, color: value >= 0 ? style.color : style.negativeColor }];
                })
              : []
          );
        });
      } else {
        const dots = output.kind === "dots";
        const line = add(
          chart.addSeries(
            LineSeries,
            {
              color: style.color,
              lineWidth: style.width,
              priceLineVisible: false,
              lastValueVisible: pane !== 0,
              // Dots (#163): a marker at each value and no line between them.
              ...(dots && { lineVisible: false, pointMarkersVisible: true, pointMarkersRadius: style.width + 1 }),
            },
            pane
          )
        );
        lines.set(output.key, line as unknown as ISeriesApi<SeriesType>);
        setters.push((drawn, values) => {
          const v = valuesOf(values);
          // A time with no value is whitespace, so a line breaks there (Supertrend's two trends),
          // and the times past the last bar are drawn too (Ichimoku's leading spans).
          line.setData(
            v?.byTime
              ? timesOf(drawn, v).map((t) => {
                  const value = v.byTime.get(t);
                  return value === undefined ? { time: ts(t) } : { time: ts(t), value };
                })
              : []
          );
        });
      }
    }
    // Fills (#163): shaded between two of the copy's lines, on the first one's price scale.
    for (const fill of info.fills ?? []) {
      const on = lines.get(fill.from);
      if (!on || !lines.has(fill.to)) continue;
      const layer = new FillLayer(chart, fillStyle(copy, fill));
      on.attachPrimitive(layer);
      setters.push((drawn, values) => {
        const v = values.get(copy.id);
        if (!v || !("outputs" in v)) return layer.setData({ times: [], from: new Map(), to: new Map() });
        layer.setData({ times: timesOf(drawn, v), from: v.outputs[fill.from] ?? new Map(), to: v.outputs[fill.to] ?? new Map() });
      });
    }
  }

  return {
    key,
    price,
    panes,
    setBars(drawn, dimExtended) {
      shownBars = drawn;
      dim = dimExtended;
      price.setData(priceSeriesData(chartType, drawn, dimExtended) as never);
      showLastClose(drawn);
      vol.setData(
        drawn.map((c) => ({ time: ts(c.time), value: c.volume, color: c.close >= c.open ? "rgba(0,200,83,0.4)" : "rgba(255,61,61,0.4)" }))
      );
    },
    tick(drawn) {
      const last = priceSeriesData(chartType, drawn, dim).at(-1);
      if (last) price.update(last as never);
      showLastClose(drawn);
    },
    setView(range) {
      if (chartType !== "baseline" || shownBars.length === 0) return;
      const base = shownBars[baseIndex(range, shownBars.length) ?? 0];
      price.applyOptions({ baseValue: { type: "price", price: base.close } });
    },
    setIndicators(drawn, values) {
      // None (a replay's first values still to come) clears the lines rather than leave others up.
      for (const set of setters) set(drawn, values ?? new Map());
    },
    remove() {
      for (const s of created) chart.removeSeries(s);
    },
  };
}

export default function ChartWidget({ widget }: { widget: WidgetInstance }) {
  const symbol = useWidgetSymbol(widget);
  // A Spread (#210): an expression of symbols charted as one, its bars worked out on the server.
  // Its Drawings and Price Alerts are kept under its normalized expression, as a symbol's are
  // (#211); it has no Chart Overlays, whose events are a company's, not an expression's.
  const spread = isSpreadSymbol(symbol);
  const setWidgetState = useTerminal((s) => s.setWidgetState);
  const pickWidgetSymbol = useTerminal((s) => s.pickWidgetSymbol);
  const setLinkInterval = useTerminal((s) => s.setLinkInterval);
  const maximized = useTerminal((s) => s.maximizedWidget === widget.id);
  const setMaximizedWidget = useTerminal((s) => s.setMaximizedWidget);

  // Its link group (#167): the charts in it share the symbol, and as the group says its Bar
  // Interval, crosshair and time scroll. The latter two go by the page's chartLinkBus.
  const group = widgetLink(widget);
  const sync = useTerminal((s) => linkSync(s.linkGroups, group));
  const groupInterval = useTerminal((s) => (group && s.linkGroups[group]?.sync.interval ? s.linkGroups[group]?.interval : undefined));
  const linkRef = useRef({ group, sync });
  linkRef.current = { group, sync };
  // A crosshair is being put where another chart's is, so this chart's own move isn't told back.
  const applyingLinkRef = useRef(false);

  // Everything the User chooses is saved in the widget's Workspace entry (#158).
  const state = useMemo(() => readChartState(widget.state), [widget.state]);
  const stateRef = useRef(state);
  stateRef.current = state;
  // The last state this chart saved itself: a widget state that isn't it came from elsewhere
  // (the server's copy from another device), and its view is shown as on a reload.
  const ownStateRef = useRef<Record<string, unknown> | undefined>(widget.state);
  const save = useCallback(
    (next: ChartState) => {
      const raw = next as unknown as Record<string, unknown>;
      ownStateRef.current = raw;
      setWidgetState(widget.id, raw);
    },
    [setWidgetState, widget.id]
  );

  const range = state.window;
  // The Bar Interval the window is asked for at, when it isn't the window's own (1m on 1D, 30m
  // on 5D, 4h on 1M, #159).
  const interval = requestedInterval(state);
  // Whether the chart's last bar ticks live with the quote: 1D, 5D and the intervals of #159.
  const live = ticksLive(range, interval);
  // EXT (eodgooch/OpenTerminal#216): show extended-hours bars, dimmed, on 1D/5D/1M. Off by default,
  // so the chart and its indicators stay on regular-hours (`core`) bars.
  const sessions = historySessions(range, state.ext);
  // EXT is in effect only on the windows that offer it.
  const showExtended = sessions === "all";
  const [legend, setLegend] = useState<Candle | null>(null);
  const [search, setSearch] = useState<{ open: boolean; with: string }>({ open: false, with: "" });
  const containerRef = useRef<HTMLDivElement>(null);
  const chartRef = useRef<IChartApi | null>(null);
  const seriesRef = useRef<SeriesSet | null>(null);
  // Baseline for merging live ticks: the last authoritative candle, extended
  // in place as ticks come in, until the next history refetch replaces it.
  const lastMergedCandleRef = useRef<Candle | null>(null);
  // The symbol's Price Alerts (#165): the active ones are lines on the price pane, and those on a
  // line Drawing (#166) mark it.
  const { data: symbolAlerts, isPending: alertsPending } = useSymbolAlerts(symbol);
  // The symbol's Drawings (#160), drawn over the price pane, the same on every chart of it.
  const drawings = useChartDrawings(symbol, containerRef, (id) => alertsOnDrawing(symbolAlerts?.alerts, id));
  const { mount: mountDrawings, show: showDrawings, setAlerted } = drawings;
  const drawingsSaveError = useDrawingsStore((s) => s.saveError);
  const drawingAlertError = useDrawingsStore((s) => s.alertError);
  // A Drawing's delete, undo or redo changed the User's alerts (#166): the lists show it.
  const alertsVersion = useDrawingsStore((s) => s.alertsVersion);
  const queryClient = useQueryClient();
  useEffect(() => {
    if (alertsVersion > 0) void queryClient.invalidateQueries({ queryKey: PRICE_ALERTS_QUERY_KEY });
  }, [alertsVersion, queryClient]);
  useEffect(() => setAlerted(activeLineAlerts(symbolAlerts?.alerts)), [symbolAlerts, setAlerted]);
  const [alertRequest, setAlertRequest] = useState<AlertRequest | null>(null);
  // A right-click on a price, offering an alert there.
  const [alertMenu, setAlertMenu] = useState<{ x: number; y: number; price: number } | null>(null);
  // The order ticket a right-click's order item opened (#215), filled in with that order.
  const [orderTicket, setOrderTicket] = useState<{ x: number; y: number; form: OrderTicketForm; key: number } | null>(null);
  // Another symbol: an order half made for the last one goes.
  useEffect(() => setOrderTicket(null), [symbol]);
  // The price series the alert lines are drawn on, rebuilt with the series.
  const [priceSeries, setPriceSeries] = useState<ISeriesApi<SeriesType> | null>(null);
  // Where the pointer is over the chart, for Alt+A.
  const pointerRef = useRef<{ x: number; y: number } | null>(null);

  // ---- Indicators (#162): registered on the server, the core's and each switched-on Plugin's ----
  const { data: indicatorInfos, error: indicatorsError } = useQuery({
    queryKey: ["indicators"],
    queryFn: fetchIndicators,
    // A Plugin switched on or off shows in the dialog within the minute, and on focus.
    staleTime: 30_000,
    refetchInterval: 60_000,
  });
  const copies = useMemo(() => shownIndicators(state.indicators, indicatorInfos), [state.indicators, indicatorInfos]);
  // How many warmup bars to load before the first drawn bar: the longest lookback among the
  // chart's Indicators, asked of the server for every saved copy, so it needn't wait for the list.
  const lookbackFor = useMemo(() => lookbackSpecs(state.indicators), [state.indicators]);
  const lookbackKey = JSON.stringify(lookbackFor);
  const { data: lookback, isError: lookbackFailed } = useQuery({
    queryKey: ["indicator-lookback", lookbackKey],
    queryFn: () => fetchLookback(lookbackFor),
    enabled: lookbackFor.length > 0,
    staleTime: Number.POSITIVE_INFINITY,
  });
  // No Indicators need none; a server that can't say gets the most it serves.
  const warmup = lookbackFor.length === 0 ? 0 : lookbackFailed ? MAX_WARMUP_BARS : lookback;

  const historyKey = interval ? ["history", symbol, range, sessions, interval] : ["history", symbol, range, sessions];
  const { data: history, error } = useQuery({
    queryKey: [...historyKey, warmup],
    // Every window asks for warmup bars too (eodgooch/OpenTerminal#224, eodgooch/OpenTerminal#232), as many as its
    // Indicators look back (#162), and the server decides which windows serve them (MAX
    // doesn't): the indicators are computed over them and the window, while only the window is
    // drawn (and the live tick merges into its last bar).
    queryFn: () => fetchHistory(symbol, range, sessions, warmup ?? 0, interval),
    enabled: warmup !== undefined,
    refetchInterval: live ? 8_000 : 60_000,
    // An Indicator that looks back further loads more warmup bars, with the same bars drawn
    // meanwhile; another symbol or window starts empty, as before.
    placeholderData: (previous, previousQuery) =>
      previousQuery && JSON.stringify(previousQuery.queryKey.slice(0, -1)) === JSON.stringify(historyKey) ? previous : undefined,
  });
  // The window's bars.
  const candles = history?.candles;
  // Shown while every provider is failing and stored bars are served instead
  // (issue eodgooch/OpenTerminal#162); the next fresh response hides it.
  const asOf = asOfLabel(history);

  // ---- older Price Bars, loaded as the chart is scrolled left (#158) ----
  const loadKey = `${symbol}|${range}|${interval ?? ""}|${sessions}`;
  // The pages belong to one load and one oldest window bar: a new day's 1D window, or another
  // symbol, starts again from its own warmup bars.
  const baseOldest = history ? (history.warmup?.[0] ?? history.candles[0])?.time ?? null : null;
  const [olderState, setOlderState] = useState<{ key: string; anchor: number | null } & OlderBars>({
    key: "",
    anchor: null,
    ...NO_OLDER_BARS,
  });
  const older: OlderBars = olderState.key === loadKey && olderState.anchor === baseOldest ? olderState : NO_OLDER_BARS;
  const bars = useMemo(
    () => (history ? chartBars(history, older, warmup ?? 0) : { drawn: [] as Candle[], hidden: [] as Candle[] }),
    [history, older, warmup]
  );
  // ---- bar replay (#170): the bars up to a moment in the past, moved on a bar at a time ----
  // Not saved: a reload, like leaving it, shows the live chart.
  const [replay, setReplay] = useState<Replay>(REPLAY_OFF);
  const replayRef = useRef(replay);
  replayRef.current = replay;
  const replaying = replay.mode === "replaying";
  // Every drawn bar, live; out of replay the chart draws them all.
  const liveDrawn = bars.drawn;
  const liveTimes = useMemo(() => liveDrawn.map((c) => c.time), [liveDrawn]);
  const liveTimesRef = useRef(liveTimes);
  liveTimesRef.current = liveTimes;
  const shownCount = useMemo(() => replayedCount(liveTimes, replay), [liveTimes, replay]);
  // What the chart draws, in replay only the bars that had ended by its moment: everything below
  // (the Indicators' calculation, the Chart Overlays' events, the comparison, the volume profile) goes by these.
  const drawn = useMemo(() => (shownCount === liveDrawn.length ? liveDrawn : liveDrawn.slice(0, shownCount)), [liveDrawn, shownCount]);
  const dispatchReplay = useCallback((action: ReplayAction) => setReplay((r) => replayReducer(r, action, liveTimesRef.current)), []);
  const loadingOlderRef = useRef<{ key: string; until: number } | null>(null);

  const loadOlder = useCallback(() => {
    if (!history || older.exhausted) return;
    const before = oldestLoaded(bars);
    if (before === null) return;
    const busy = loadingOlderRef.current;
    if (busy && busy.key === `${loadKey}|${before}` && Date.now() < busy.until) return;
    const key = `${loadKey}|${before}`;
    loadingOlderRef.current = { key, until: Number.POSITIVE_INFINITY };
    fetchBarsBefore(symbol, range, sessions, before, OLDER_PAGE_BARS, interval).then(
      (page) => {
        const fresh = page.filter((c) => c.time < before);
        setOlderState((prev) => {
          const kept = prev.key === loadKey && prev.anchor === baseOldest ? prev.bars : [];
          return { key: loadKey, anchor: baseOldest, bars: [...fresh, ...kept], exhausted: page.length < OLDER_PAGE_BARS };
        });
        loadingOlderRef.current = null;
      },
      () => {
        // Tried again on the next scroll after a while, not in a loop.
        loadingOlderRef.current = { key, until: Date.now() + OLDER_RETRY_MS };
      }
    );
  }, [history, older.exhausted, bars, loadKey, symbol, range, sessions, interval, baseOldest]);
  const loadOlderRef = useRef(loadOlder);
  loadOlderRef.current = loadOlder;
  // A replay at a moment before every bar of this Bar Interval (a finer one picked in it, whose
  // bars aren't kept as far back) loads older bars until some ended by it, or history runs out.
  const replayEmpty = replaying && drawn.length === 0 && liveDrawn.length > 0;
  useEffect(() => {
    if (replayEmpty) loadOlder();
  }, [replayEmpty, loadOlder]);

  // ---- the view ----
  // A saved view waiting to be shown: restored on load, or kept from before a Bar Interval
  // change. It stays until the bars it needs are loaded (or history runs out), or the User
  // moves the chart.
  const pendingViewRef = useRef<ChartView | null>(state.view);
  // The pending view is a Bar Interval's pick that reached the last bar, so it leaves room past
  // it for the values an Indicator draws ahead (#177), as the span picked from did. Needed only for
  // a pick during a replay, kept as a span of times: a view following the newest bar leaves the
  // room anyway (#183), and a pick outside a replay is kept as one (#184).
  const pendingRoomRef = useRef(false);
  // The view in place is the code's, ending at the last bar and leaving room past it for the
  // values ahead (#177): its left edge, kept as they arrive or change. Null once the User, a
  // Link Group or a replay moves it, or for a saved view stopping short of the newest bar.
  const roomViewRef = useRef<{ from: number } | null>(null);
  // The most bars the Indicators' values drawn reach past the last bar (aheadBars, below).
  const aheadRef = useRef(0);
  // The User has moved the chart since its zoom preset was picked.
  const userMovedRef = useRef(state.view !== null);
  // The visible span is changing because of the User (a drag, pinch or wheel), not the code.
  const userDrivingRef = useRef(false);
  // The view a replay last set, until the library applies it (onRange).
  const replaySetRef = useRef<LogicalRange | null>(null);
  const drawnTimesRef = useRef<number[]>([]);
  // The drawn bars' usual spacing: how long a bar of this chart is, as its link group's other charts are told.
  const spacingRef = useRef(60);
  const saveViewTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const [presetNonce, setPresetNonce] = useState(0);

  const saveViewNow = useCallback(() => {
    if (saveViewTimer.current) clearTimeout(saveViewTimer.current);
    saveViewTimer.current = null;
    // The view saved is the live chart's, which leaving a replay goes back to.
    if (replayRef.current.mode === "replaying") return;
    const r = chartRef.current?.timeScale().getVisibleLogicalRange();
    // Saved without the room past the last bar for the values ahead (#177), however the User
    // moved it since: the bars shown.
    const shown = r && aheadRef.current > 0 ? withoutRoomAhead(r, drawnTimesRef.current.length) : r;
    const view = shown ? viewOf(shown, drawnTimesRef.current) : null;
    if (view) save({ ...stateRef.current, view });
  }, [save]);
  const saveViewSoon = useCallback(() => {
    if (saveViewTimer.current) clearTimeout(saveViewTimer.current);
    saveViewTimer.current = setTimeout(saveViewNow, SAVE_VIEW_MS);
  }, [saveViewNow]);
  // A view not saved yet when the widget goes (maximized, restored, removed) is saved now.
  const flushViewRef = useRef(() => {});
  flushViewRef.current = () => {
    if (saveViewTimer.current) saveViewNow();
  };
  useEffect(() => () => flushViewRef.current(), []);

  // The server's copy of the Workspace, saved on another device, can arrive after the chart
  // has opened: its view is shown as on a reload, its preset zoomed to.
  useEffect(() => {
    if (widget.state === ownStateRef.current) return;
    ownStateRef.current = widget.state;
    pendingViewRef.current = stateRef.current.view;
    pendingRoomRef.current = false;
    userMovedRef.current = stateRef.current.view !== null;
    setPresetNonce((n) => n + 1);
  }, [widget.state]);

  // Another symbol, window or sessions loads other bars: the saved view (if the User moved
  // the chart) is shown again over them, as on a reload.
  const loadKeyRef = useRef(loadKey);
  useEffect(() => {
    if (loadKeyRef.current === loadKey) return;
    loadKeyRef.current = loadKey;
    pendingViewRef.current = stateRef.current.view;
  }, [loadKey]);

  // Same fast-polled quote the quote widget uses, shared via the react-query
  // cache — only polled while the chart ticks live (1D/5D, and 1m, 30m and 4h).
  // A replay takes no live ticks; leaving it, they come again.
  const { data: liveQuote, error: liveQuoteError, dataUpdatedAt: liveQuoteUpdatedAt } = useLivePrice(symbol, live && !replaying);
  const livePrice = liveQuote?.price ?? null;

  // Ticks once a second purely to re-evaluate freshness (see below) against
  // the current time, so a feed that silently stops updating is caught
  // (shown as "stale") even though nothing else about the component changed.
  const [nowTick, setNowTick] = useState(() => Date.now());
  useEffect(() => {
    if (!live) return;
    const t = setInterval(() => setNowTick(Date.now()), 1_000);
    return () => clearInterval(t);
  }, [live]);

  // The Market Sessions the chart is showing: `core`, plus with EXT on each
  // extended session the served bars cover (extendedHours.ts).
  const shown = useMemo(() => shownSessions({ ext: showExtended, candles }), [showExtended, candles]);

  // Freshness indicator state (1D/5D only) — "live" during a shown session with a
  // healthy, recently-updated quote feed; "closed" outside the shown sessions (eodgooch/OpenTerminal#216);
  // "stale" if the feed is erroring or hasn't ticked recently, which is what
  // keeps a dead/rate-limited provider from showing a misleading "LIVE" tag.
  const freshness: FreshnessState | null = chartFreshnessState({
    range,
    interval,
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
    for (const c of drawn) m.set(c.time, c);
    return m;
  }, [drawn]);
  const byTimeRef = useRef(byTime);
  byTimeRef.current = byTime;
  const drawnRef = useRef(drawn);
  drawnRef.current = drawn;

  // The last bar as the live quote has moved it, for the Indicators to tick with the price. It
  // belongs to the bars it was merged onto: a refetch's own last bar replaces it.
  // Bumped on leaving a replay, so the live quote is merged again over the live bars.
  const [liveTickNonce, setLiveTickNonce] = useState(0);
  const [liveBar, setLiveBar] = useState<{ drawn: Candle[]; bar: Candle } | null>(null);
  // Every value drawn is the server's (#162): it is posted the loaded bars, hidden warmup bars
  // included, and calculates each copy; only the drawn bars' values are drawn. VWAP is anchored
  // to the Chart Window's own first bar.
  const specs = useMemo(() => indicatorSpecs(copies), [copies]);
  // The live bar, while it belongs to the bars drawn.
  const liveLast = liveBar && liveBar.drawn === drawn ? liveBar.bar : null;
  const wantedBars = useMemo(() => calculationBars(bars.hidden, drawn, liveLast), [bars.hidden, drawn, liveLast]);
  const anchor = candles?.[0]?.time;
  const specsKey = JSON.stringify(specs);
  const wanted = useMemo(
    () => ({ key: JSON.stringify([symbol, specsKey, anchor]), bars: wantedBars, copies, specs, anchor }),
    [symbol, specsKey, anchor, wantedBars, copies, specs]
  );
  // What is calculated (#173): what's wanted, but a live tick or a replay step only once the last
  // calculation is answered and CALCULATION_INTERVAL_MS has passed since it was sent.
  const [sent, setSent] = useState<{ calc: typeof wanted; at: number } | null>(null);
  const calc = sent?.calc ?? wanted;
  const calcBars = calc.bars;
  const { data: calculated, isFetching: calculating } = useQuery({
    // The symbol, Indicators and anchor are the calculation's own (`key`), not the chart's now,
    // which a calculation still waiting to be sent may not be over yet.
    queryKey: ["indicator-values", calc.key, barsFingerprint(calcBars)],
    queryFn: async () => {
      const results = await calculateIndicators(calcBars, calc.anchor, calc.specs);
      return { values: valuesByCopy(calc.copies, calcBars.map((b) => b.time), results), last: calcBars.at(-1)?.time ?? null };
    },
    enabled: calc.specs.length > 0 && calcBars.length > 0 && drawn.length > 0,
    staleTime: Number.POSITIVE_INFINITY,
    // The lines stay up while the next values are calculated (each live tick, say): values are
    // keyed by bar time, so last answer's are drawn at the right bars.
    placeholderData: keepPreviousData,
  });
  useEffect(() => {
    if (sent?.calc === wanted) return;
    const wait = calculationWait(sent && { key: sent.calc.key, bars: sent.calc.bars, at: sent.at }, wanted, Date.now(), calculating);
    if (wait === null) return;
    const send = () => setSent({ calc: wanted, at: Date.now() });
    if (wait === 0) return send();
    const timer = setTimeout(send, wait);
    return () => clearTimeout(timer);
  }, [sent, wanted, calculating]);
  // The last answer stays up while the next is calculated, but in replay only one calculated over
  // bars it shows: entering it, the live bars' values (Ichimoku's lagging span is a later close,
  // its leading spans run ahead of the last bar) wait for the replayed bars' own.
  const lastShown = drawn.at(-1)?.time ?? null;
  const indicatorValues =
    specs.length > 0 && calculated && (!replaying || (calculated.last !== null && lastShown !== null && calculated.last <= lastShown))
      ? calculated.values
      : null;
  // The most bars the values drawn reach past the last bar (#177).
  const aheadBars = mostBarsAhead(indicatorValues);
  aheadRef.current = aheadBars;

  // The lines an alert on an Indicator can be on (#171), each with its value at the last bar.
  const indicatorLines = useMemo(() => indicatorLineChoices(copies, indicatorValues, lastShown), [copies, indicatorValues, lastShown]);

  const indicatorRows = useMemo(() => {
    if (!legend) return [];
    const t = legend.time;
    return copies.map((s) => {
      const label = indicatorLabel(s);
      const values = indicatorValues?.get(s.copy.id);
      const color = outputStyle(s.copy, s.info.outputs[0]).color;
      if (values && "error" in values) return { id: s.copy.id, label, value: "—", color, title: values.error };
      const parts = s.info.outputs.map((o) => fmt(values?.outputs[o.key]?.get(t)));
      return { id: s.copy.id, label, value: parts.join(" / "), color, title: undefined };
    });
  }, [legend, copies, indicatorValues]);

  useEffect(() => {
    setLegend(drawn.length > 0 ? drawn[drawn.length - 1] : null);
  }, [drawn]);

  // ---- Chart Overlays (#164): events marked at their bars, the core's and each switched-on Plugin's ----
  const { data: overlayInfos, error: overlaysError } = useQuery({
    queryKey: ["chart-overlays"],
    queryFn: fetchChartOverlays,
    // A Plugin switched on or off shows in the menu, and its markers come or go, within the minute.
    staleTime: 30_000,
    refetchInterval: 60_000,
  });
  // The ones turned on that are registered now, in the order they were turned on: their rows. A
  // levels Overlay (#192) takes no row; it draws its lines and bands across the pane instead.
  const turnedOnOverlays = useMemo(
    () => (spread ? [] : state.overlays.flatMap((key) => overlayInfos?.find((i) => i.key === key) ?? [])),
    [spread, state.overlays, overlayInfos]
  );
  const shownOverlays = useMemo(() => turnedOnOverlays.filter((i) => i.kind !== "levels"), [turnedOnOverlays]);
  const levelOverlays = useMemo(() => turnedOnOverlays.filter((i) => i.kind === "levels"), [turnedOnOverlays]);
  const overlayResults = useQueries({
    combine: combineOverlayResults,
    queries: shownOverlays.map((info) => ({
      queryKey: ["chart-overlay-events", info.key, symbol],
      queryFn: () => fetchOverlayEvents(info.key, symbol),
      // Filings and earnings dates change a few times a day at most.
      staleTime: 10 * 60_000,
      refetchInterval: 30 * 60_000,
    })),
  });
  const overlayGroups = useMemo(() => {
    // One still loading, or failing, keeps its row, so the others' markers don't move.
    // In replay, only the events that had happened by its moment, nothing still to come.
    const shown: OverlayEvents[] = shownOverlays.map((info, i) => ({ info, events: replayedEvents(overlayResults[i]?.data ?? [], replay) }));
    const now = replay.mode === "replaying" ? replay.until : Date.now() / 1000;
    return placeOverlayEvents(shown, drawn.map((c) => c.time), now);
  }, [shownOverlays, overlayResults, drawn, replay]);
  // ---- levels Chart Overlays (#192): the Options Levels' max pain and implied move, at the expiry picked ----
  const levelResults = useQueries({
    combine: combineLevelResults,
    queries: levelOverlays.map((info) => {
      const choice = overlaySettings(state, info.key).choice;
      return {
        queryKey: ["chart-overlay-levels", info.key, symbol, choice ?? null],
        queryFn: () => fetchOverlayLevels(info.key, symbol, choice),
        // An option chain's prices and open interest move through the session; the server keeps a chain a minute.
        staleTime: 60_000,
        refetchInterval: 2 * 60_000,
      };
    }),
  });
  const levelAnswers = useMemo(() => {
    const out = new Map<string, ChartOverlayLevels>();
    levelOverlays.forEach((info, i) => {
      const data = levelResults[i]?.data;
      if (data) out.set(info.key, data);
    });
    return out;
  }, [levelOverlays, levelResults]);
  // The bands are about the last close the chart shows: the last drawn bar's, a replayed one's in replay.
  const shownClose = drawn.length > 0 ? drawn[drawn.length - 1].close : null;
  // Each one's levels as drawn, by key, for its legend row; all of them together for the layer.
  const drawnByOverlay = useMemo(() => {
    const out = new Map<string, OverlayDrawnLevels>();
    for (const info of levelOverlays) {
      const answer = levelAnswers.get(info.key);
      if (answer) out.set(info.key, drawnLevels(info, answer, overlaySettings(state, info.key).off, shownClose));
    }
    return out;
  }, [levelOverlays, levelAnswers, state, shownClose]);
  const shownLevels = useMemo(() => mergeLevels([...drawnByOverlay.values()]), [drawnByOverlay]);
  const levelsLayerRef = useRef<LevelsLayer | null>(null);
  const overlayErrors = useMemo(() => {
    const out = new Map<string, string>();
    shownOverlays.forEach((info, i) => {
      const err = overlayResults[i]?.error;
      if (err) out.set(info.key, err.message);
    });
    levelOverlays.forEach((info, i) => {
      const err = levelResults[i]?.error;
      if (err) out.set(info.key, err.message);
    });
    return out;
  }, [shownOverlays, overlayResults, levelOverlays, levelResults]);
  const overlayLayerRef = useRef<OverlayLayer | null>(null);
  // ---- a Backtest's trades (#205): the Backtest widget's last run of this symbol, marked unless switched off here ----
  const shownBacktest = useBacktestChart((s) => s.bySymbol[symbol]);
  const tradesOn = state.backtestTrades && !!shownBacktest;
  const tradeMarks = useMemo(
    () => (tradesOn && shownBacktest ? placeTrades(shownBacktest, drawn.map((c) => c.time), Date.now() / 1000) : []),
    [tradesOn, shownBacktest, drawn]
  );
  const tradesLayerRef = useRef<TradesLayer | null>(null);
  // A trade picked in the report, to scroll to once its bars are loaded: only one picked while
  // this chart is open, of the run it marks, and only while it marks the trades. Another symbol
  // picked meanwhile gives it up.
  const tradeFocus = useBacktestChart((s) => s.focus);
  const focusOfShown = tradeFocus && shownBacktest && tradeFocus.symbol === symbol && tradeFocus.owner === shownBacktest.owner ? tradeFocus : null;
  const seenFocusRef = useRef(tradeFocus?.nonce ?? 0);
  const [pendingTrade, setPendingTrade] = useState<{ symbol: string; id: number } | null>(null);
  useEffect(() => {
    if (!tradeFocus || tradeFocus.nonce === seenFocusRef.current) return;
    seenFocusRef.current = tradeFocus.nonce;
    if (focusOfShown && tradesOn) setPendingTrade({ symbol, id: focusOfShown.tradeId });
  }, [tradeFocus, focusOfShown, symbol, tradesOn]);
  // The marker the pointer is over, or that was tapped (`pinned`), whose events are shown.
  const [overlayTip, setOverlayTip] = useState<{ spot: MarkerSpot; pinned: boolean } | null>(null);

  // ---- Symbol Comparison (#168): other symbols as percent-change lines from the first bar in view ----
  // The chart's own symbol, compared before it was picked, isn't drawn twice.
  const compareKey = state.compare.filter((s) => s !== symbol).join(",");
  const compareSymbols = useMemo(() => (compareKey ? compareKey.split(",") : []), [compareKey]);
  // Each line's colour goes by its place in the saved list.
  const allCompared = state.compare;
  const compared = useComparedBars(compareSymbols, { range, sessions, interval, live }, drawn[0]?.time ?? null);
  // Each compared symbol's close at each drawn bar.
  const aligned = useMemo(() => {
    const times = drawn.map((c) => c.time);
    const out = new Map<string, (number | null)[]>();
    for (const s of compareSymbols) out.set(s, alignCloses(times, compared.get(s)?.bars ?? []));
    return out;
  }, [drawn, compareSymbols, compared]);
  const alignedRef = useRef(aligned);
  alignedRef.current = aligned;
  const [compareOpen, setCompareOpen] = useState(false);
  // The lines, by symbol, on the chart there is now.
  const compareLinesRef = useRef(new Map<string, ISeriesApi<"Line">>());
  // The price series the lines were added over.
  const compareOverRef = useRef<ISeriesApi<SeriesType> | null>(null);
  // The drawn bar the comparison is from: the first in view, null while nothing is compared.
  const [compareBase, setCompareBase] = useState<number | null>(null);
  const compareBaseRef = useRef<number | null>(null);
  // The comparison drawn again from the first bar in view, when that bar is another (or `force`):
  // each line rescaled so it meets the price there, and the price scale labelled as the change
  // from that bar's close (chartCompare.ts says why not the library's percentage mode).
  const rebaseRef = useRef<(force: boolean) => void>(() => {});
  rebaseRef.current = (force) => {
    const chart = chartRef.current;
    const price = seriesRef.current?.price;
    const lines = compareLinesRef.current;
    const bars = drawnRef.current;
    if (!chart || !price || lines.size === 0) return;
    const base = baseIndex(chart.timeScale().getVisibleLogicalRange(), bars.length);
    if (base === null || (!force && base === compareBaseRef.current)) return;
    compareBaseRef.current = base;
    setCompareBase(base);
    const basePrice = bars[base].close;
    const priceFormat = { type: "custom" as const, minMove: 0.01, formatter: (p: number) => formatPercent(percentFrom(p, basePrice)) };
    price.applyOptions({ priceFormat });
    const times = bars.map((c) => c.time);
    for (const [s, line] of lines) {
      line.applyOptions({ priceFormat });
      line.setData(comparisonLine(times, alignedRef.current.get(s) ?? [], base, basePrice).map((p) => ({ ...p, time: ts(p.time) })));
    }
  };

  // ---- the visible-range volume profile (#169): volume by price over the bars in view ----
  const profileLayerRef = useRef<ProfileLayer | null>(null);
  // Worked out again whenever the bars in view change: the view moved, new bars, a rebuilt price
  // series, other settings. It is of the real bars, on a Heikin Ashi chart too.
  const drawProfileRef = useRef<() => void>(() => {});
  // The drawn bars with the live quote's last bar, until new bars replace them.
  const tickedBarsRef = useRef<{ drawn: Candle[]; bars: Candle[] } | null>(null);
  drawProfileRef.current = () => {
    const layer = profileLayerRef.current;
    const chart = chartRef.current;
    const price = seriesRef.current?.price;
    if (!layer || !chart || !price) return;
    const { on, rows } = stateRef.current.volumeProfile;
    if (!on) {
      layer.setProfile(null);
      layer.detach();
      return;
    }
    layer.attachTo(price);
    const ticked = tickedBarsRef.current;
    const bars = ticked && ticked.drawn === drawnRef.current ? ticked.bars : drawnRef.current;
    layer.setProfile(volumeProfile(visibleBars(bars, chart.timeScale().getVisibleLogicalRange()), rows));
  };

  // ---- the TPO (#213): each day's market profile of regular hours ----
  // Built from the stored 30-minute bars of regular hours, whatever the chart's own Bar Interval:
  // TPO_WINDOW's, with enough before them for TPO_DAYS days. Not for a Spread, which has no
  // bars of its own to trade, nor crypto, which has no regular hours (the symbol's alerts say
  // whether it trades at all hours, so it waits for them).
  const tpoOffered = !spread && !alertsPending && symbolAlerts?.allHours !== true;
  const tpoShown = state.tpo && tpoOffered;
  const tpoQuery = useQuery({
    queryKey: ["tpo-bars", symbol],
    queryFn: async () => {
      const served = await fetchHistory(symbol, TPO_WINDOW, "core", TPO_WARMUP_BARS, "30m");
      return [...(served.warmup ?? []), ...served.candles];
    },
    enabled: tpoShown,
    staleTime: 30_000,
    refetchInterval: tpoShown ? 60_000 : false,
  });
  const tpoBars = tpoShown && Array.isArray(tpoQuery.data) ? tpoQuery.data : null;
  const tpoError = tpoShown && tpoQuery.error ? (tpoQuery.error as Error).message : null;
  const replayUntil = replay.mode === "replaying" ? replay.until : undefined;
  const profiles = useMemo(() => (tpoBars ? tpoProfiles(tpoBars, { until: replayUntil }) : []), [tpoBars, replayUntil]);
  const tpoLayerRef = useRef<TpoLayer | null>(null);

  // ---- the order and position lines (#214): the User's working orders and open Positions in the symbol ----
  // From every Linked Portfolio, through the Open Orders and Portfolio widgets' own queries. Only
  // on an equity: a Spread is no instrument an order or Position holds, and crypto isn't held in a
  // Linked Portfolio's Positions. Hidden during a Bar Replay, as they are now, not then.
  const brokerLinesOffered = !spread && !alertsPending && symbolAlerts?.allHours !== true;
  const brokerLinesResult = useBrokerLines(symbol, brokerLinesOffered, state.brokerLines && !replaying);
  // Orders from the chart (#215): on an equity as the lines are, not an index, and not during a
  // Bar Replay or the picking of its bar (its prices are then, not now).
  const ordersOffered = brokerLinesOffered && chartTradable(symbol) && replay.mode === "off";
  // A replay started meanwhile closes an open order ticket: it doesn't come back half filled in after.
  useEffect(() => {
    if (replay.mode !== "off") setOrderTicket(null);
  }, [replay.mode]);
  const brokerLinesLayerRef = useRef<BrokerLinesLayer | null>(null);

  // ---- dragging an order line to a new price (#216) ----
  // The drag only moves the line; letting go opens the Open Orders widget's own replace view over
  // the chart at the new price, previewed at once, and only its SEND REPLACEMENT sends. Closing it
  // puts the line back. Offered where Chart Orders are, with the lines on show and no Drawing tool picked.
  const [lineReplace, setLineReplace] = useState<{
    line: BrokerLine;
    order: OpenOrder;
    price: number;
    x: number;
    y: number;
    key: number;
    answer?: OrderResult;
  } | null>(null);
  const [lineNotice, setLineNotice] = useState<string | null>(null);
  const linesDraggable = ordersOffered && state.brokerLines && drawn.length > 0 && !drawings.tool;
  const guard = useLineReplaceGuard(brokerLinesResult.ordersOf, ordersOffered && state.brokerLines && brokerLinesResult.linked);
  const lineDrag = useOrderLineDrag({
    containerRef,
    chartRef,
    series: priceSeries,
    lines: brokerLinesResult.lines,
    enabled: linesDraggable,
    refuse: guard.refuse,
    onRefused: setLineNotice,
    onDrop: (line, price, at) => {
      // The order as it is now, which the replacement keeps but for the price dragged.
      const order = line.orderId === null ? undefined : brokerLinesResult.ordersOf(line.portfolioId)?.find((o) => o.id === line.orderId);
      const target = guard.target(line.portfolioId);
      if (!order || !brokerLinesResult.lines.some((l) => l.key === line.key) || !target) {
        setLineNotice(lineGoneNotice(line));
        return;
      }
      if (price === line.price) return;
      const limits = guard.limitsOf(target.link.brokerId);
      if (!draggedForm(order, replaceFormFor(order, offeredChoices(limits).timeInForce), price)) {
        setLineNotice("An order can't be moved to that price: it would come out 0 or less.");
        return;
      }
      setLineNotice(null);
      setOrderTicket(null);
      setAlertMenu(null);
      setLineReplace({ line, order, price, x: at.x, y: at.y, key: Date.now() });
    },
  });
  // The order filled or was cancelled under the drag: it is given up, and the chart says so.
  const { drag: dragged, cancel: cancelDrag } = lineDrag;
  useEffect(() => {
    if (dragged && !brokerLinesResult.lines.some((l) => l.key === dragged.line.key)) {
      cancelDrag();
      setLineNotice(lineGoneNotice(dragged.line));
    }
  }, [dragged, brokerLinesResult.lines, cancelDrag]);
  // Another symbol, a replay, or the lines switched off: the replace view goes, sending nothing.
  useEffect(() => {
    if (!linesDraggable && !lineReplace?.answer) setLineReplace(null);
  }, [linesDraggable, lineReplace?.answer]);
  useEffect(() => {
    setLineReplace(null);
    setLineNotice(null);
  }, [symbol]);
  // What the layer draws: a dragged line at its new price, while it is dragged and while its replace view is open.
  const moved = dragged ?? (lineReplace && !lineReplace.answer ? lineReplace : null);
  const linesShown = useMemo(
    () => (moved ? brokerLinesResult.lines.map((l) => (l.key === moved.line.key ? movedLine(l, moved.price) : l)) : brokerLinesResult.lines),
    [moved, brokerLinesResult.lines]
  );

  // ---- the chart itself: made once, its series and data updated in place ----
  const hasBars = drawn.length > 0;
  useEffect(() => {
    const el = containerRef.current;
    if (!el || !hasBars) return;
    const chart = createChart(el, {
      layout: {
        background: { color: CANVAS.background },
        textColor: CANVAS.text,
        fontSize: 11,
        fontFamily: CANVAS.font,
        attributionLogo: false,
        panes: { separatorColor: CANVAS.rule, separatorHoverColor: "rgba(255,176,32,0.25)" },
      },
      grid: { vertLines: { color: CANVAS.grid }, horzLines: { color: CANVAS.grid } },
      crosshair: { mode: 0 },
      timeScale: { borderColor: CANVAS.rule },
      rightPriceScale: { borderColor: CANVAS.rule },
      autoSize: true,
      // Mouse-wheel is left free for page scrolling in the grid — zoom via drag, pinch (a
      // tablet's two fingers), or the zoom presets; a maximized chart takes the wheel (below).
      handleScroll: { mouseWheel: false, pressedMouseMove: true, horzTouchDrag: true, vertTouchDrag: true },
      handleScale: { mouseWheel: false, pinch: true, axisPressedMouseMove: true },
    });
    chartRef.current = chart;
    const unmountDrawings = mountDrawings(chart);
    overlayLayerRef.current = new OverlayLayer(chart);
    levelsLayerRef.current = new LevelsLayer(chart);
    tradesLayerRef.current = new TradesLayer(chart);
    profileLayerRef.current = new ProfileLayer();
    tpoLayerRef.current = new TpoLayer(chart);
    brokerLinesLayerRef.current = new BrokerLinesLayer();

    // The pointer is over this chart: its crosshair is the User's, for the group to follow.
    let pointerOver = false;
    const publishCrosshair = (time: number | null) => {
      const link = linkRef.current;
      if (link.group && link.sync?.crosshair) chartLinkBus.publish(link.group, widget.id, { kind: "crosshair", time, span: spacingRef.current });
    };
    const onEnter = () => {
      pointerOver = true;
    };
    // Leaving, the group's other crosshairs go too.
    const onLeave = () => {
      if (pointerOver) publishCrosshair(null);
      pointerOver = false;
    };
    el.addEventListener("pointerenter", onEnter);
    el.addEventListener("pointerleave", onLeave);

    const onRange = (r: ChartLogicalRange | null) => {
      // A replay's view set last has been applied, or the User moved it (the library's own moves
      // as bars are set, before it applies it, aren't either).
      const carried = replaySetRef.current;
      if (carried && (userDrivingRef.current || (r && Math.abs(r.from - carried.from) < 1e-6 && Math.abs(r.to - carried.to) < 1e-6))) {
        replaySetRef.current = null;
      }
      // A comparison, a baseline's base and the volume profile are of the bars in view, however
      // the view moved.
      rebaseRef.current(false);
      seriesRef.current?.setView(r);
      drawProfileRef.current();
      if (!r || !userDrivingRef.current) return;
      userMovedRef.current = true;
      pendingViewRef.current = null;
      pendingRoomRef.current = false;
      roomViewRef.current = null;
      // A marker's details stay with the marker, which the User just moved.
      setOverlayTip(null);
      saveViewSoon();
      if (nearFirstBar(r)) loadOlderRef.current();
      // The span the User moved to, for the group's charts sharing the time scroll (#167): as bar
      // times, to the end of its last bar, so a finer chart shows that bar's own bars too.
      const link = linkRef.current;
      const span = link.group && link.sync?.time ? spanOf(r, drawnTimesRef.current) : null;
      if (link.group && span && "range" in span) {
        const view = { range: { from: span.range.from, to: span.range.to + spacingRef.current - 1 } };
        chartLinkBus.publish(link.group, widget.id, { kind: "range", view });
      }
    };
    chart.timeScale().subscribeVisibleLogicalRangeChange(onRange);
    chart.subscribeCrosshairMove((param) => {
      if (!param.time) {
        setLegend(lastMergedCandleRef.current);
      } else {
        const hit = byTimeRef.current.get(param.time as number);
        if (hit) setLegend(hit);
      }
      // Where the User's crosshair is, for the group's charts sharing it (#167): only while the
      // pointer is over this chart, so a crosshair put here from another chart (which the library
      // reports again as bars update) is never told back.
      if (applyingLinkRef.current || !pointerOver) return;
      const time = param.time === undefined ? null : (param.time as number);
      publishCrosshair(time);
    });

    // What the User does to the chart, so its range changes are saved as their view.
    // It lapses a moment after the last of it, so a range change the code causes later (a
    // resize, bars added) isn't taken for the User's.
    let lapse: ReturnType<typeof setTimeout> | undefined;
    const drive = () => {
      userDrivingRef.current = true;
      if (lapse) clearTimeout(lapse);
      lapse = setTimeout(() => {
        userDrivingRef.current = false;
      }, DRIVE_LAPSE_MS);
    };
    const driveIfPressed = (e: PointerEvent) => {
      if (e.buttons) drive();
    };
    // A pane separator dragged: keep each pane's share of the height.
    const savePanes = () => {
      const set = seriesRef.current;
      if (!set) return;
      const panes = chart.panes();
      const sizes = { ...stateRef.current.paneSizes };
      let changed = false;
      set.panes.forEach((id, i) => {
        const f = panes[i]?.getStretchFactor();
        if (f !== undefined && Math.abs((sizes[id] ?? 1) - f) > 1e-3) {
          sizes[id] = Math.round(f * 1000) / 1000;
          changed = true;
        }
      });
      if (changed) save({ ...stateRef.current, paneSizes: sizes });
    };
    el.addEventListener("pointerdown", drive);
    el.addEventListener("pointermove", driveIfPressed);
    el.addEventListener("wheel", drive, { passive: true });
    el.addEventListener("touchstart", drive, { passive: true });
    el.addEventListener("touchmove", drive, { passive: true });
    el.addEventListener("pointerup", savePanes);
    return () => {
      if (lapse) clearTimeout(lapse);
      el.removeEventListener("pointerdown", drive);
      el.removeEventListener("pointermove", driveIfPressed);
      el.removeEventListener("wheel", drive);
      el.removeEventListener("touchstart", drive);
      el.removeEventListener("touchmove", drive);
      el.removeEventListener("pointerup", savePanes);
      el.removeEventListener("pointerenter", onEnter);
      el.removeEventListener("pointerleave", onLeave);
      // A chart going (maximized away, removed) takes the crosshair it was showing the group with it.
      onLeave();
      unmountDrawings();
      overlayLayerRef.current = null;
      levelsLayerRef.current = null;
      tradesLayerRef.current = null;
      profileLayerRef.current = null;
      tpoLayerRef.current = null;
      brokerLinesLayerRef.current = null;
      chart.remove();
      chartRef.current = null;
      seriesRef.current = null;
      compareLinesRef.current = new Map();
      setPriceSeries(null);
      drawnTimesRef.current = [];
    };
  }, [hasBars, save, saveViewSoon, mountDrawings, widget.id]);

  // ---- link groups (#167): the crosshair and the time scroll of the group's other charts ----
  const olderExhaustedRef = useRef(older.exhausted);
  olderExhaustedRef.current = older.exhausted;
  const crosshairSync = group !== null && !!sync?.crosshair;
  useEffect(() => {
    if (!group || !crosshairSync || !hasBars) return;
    return chartLinkBus.subscribe(group, widget.id, (event) => {
      if (event.kind !== "crosshair") return;
      const chart = chartRef.current;
      const series = seriesRef.current?.price;
      if (!chart || !series) return;
      // The bar at the same time, whatever this chart's Bar Interval.
      const time = event.time === null ? null : barForTime(drawnTimesRef.current, event.time, event.span);
      const bar = time === null ? undefined : byTimeRef.current.get(time);
      applyingLinkRef.current = true;
      try {
        if (bar) {
          chart.setCrosshairPosition(bar.close, ts(bar.time), series);
          setLegend(bar);
        } else {
          chart.clearCrosshairPosition();
          setLegend(lastMergedCandleRef.current);
        }
      } finally {
        applyingLinkRef.current = false;
      }
    });
  }, [group, crosshairSync, hasBars, widget.id]);

  const timeSync = group !== null && !!sync?.time;
  useEffect(() => {
    if (!group || !timeSync || !hasBars) return;
    return chartLinkBus.subscribe(group, widget.id, (event) => {
      if (event.kind !== "range") return;
      const chart = chartRef.current;
      const times = drawnTimesRef.current;
      // The same span of time, over this chart's own bars: the code moves it, not the User, so
      // it isn't told back.
      const target = rangeOf(event.view, times);
      if (!chart || !target) return;
      userMovedRef.current = true;
      userDrivingRef.current = false;
      pendingRoomRef.current = false;
      roomViewRef.current = null;
      setOverlayTip(null);
      chart.timeScale().setVisibleLogicalRange(target);
      if (needsOlderFor(event.view, times) && !olderExhaustedRef.current) {
        // Shown in full once the older bars it reaches back to are loaded.
        pendingViewRef.current = event.view;
        loadOlderRef.current();
      } else {
        pendingViewRef.current = null;
        saveViewSoon();
      }
    });
  }, [group, timeSync, hasBars, widget.id, saveViewSoon]);

  // A maximized chart has no page to scroll, so the wheel scrolls and zooms it.
  useEffect(() => {
    chartRef.current?.applyOptions({
      handleScroll: { mouseWheel: maximized },
      handleScale: { mouseWheel: maximized },
    });
  }, [maximized, hasBars]);

  // The series are rebuilt when the chart type or the copies drawn change (which, where, in what
  // colours); new parameters or bars only set their data.
  const structureKey = `${state.chartType}|${JSON.stringify(
    copies.map((s) => [
      s.copy.id,
      s.info.key,
      paneOf(s),
      s.info.outputs.map((o) => [o.key, o.kind, outputStyle(s.copy, o)]),
      (s.info.fills ?? []).map((f) => [f.key, f.from, f.to, fillStyle(s.copy, f)]),
    ])
  )}`;
  const copiesRef = useRef(copies);
  copiesRef.current = copies;
  useEffect(() => {
    const chart = chartRef.current;
    if (!chart || drawn.length === 0) return;
    const timeScale = chart.timeScale();
    const prevRange: LogicalRange | null = timeScale.getVisibleLogicalRange();
    const prevTimes = drawnTimesRef.current;

    let set = seriesRef.current;
    if (!set || set.key !== structureKey) {
      set?.remove();
      set = buildSeries(chart, state.chartType, copiesRef.current, structureKey);
      seriesRef.current = set;
      setPriceSeries(set.price);
      const panes = chart.panes();
      set.panes.forEach((id, i) => panes[i]?.setStretchFactor(stateRef.current.paneSizes[id] ?? 1));
    }
    // Times are shown whenever the bars are intraday (1D/5D, and 1M's hourly
    // bars), never for daily UTC-midnight bars such as VIX's (issue eodgooch/OpenTerminal#167).
    const time = chartTimeOptions(drawn);
    // In replay the view is moved here alone (replayRange): the library's own shift on a new bar,
    // with the last bar in view, would move it a bar each step.
    const shiftVisibleRangeOnNewBar = replayRef.current.mode !== "replaying";
    chart.applyOptions({ timeScale: { ...time.timeScale, shiftVisibleRangeOnNewBar }, localization: time.localization });
    set.setBars(drawn, showExtended);
    showDrawings(set.price, drawn);
    overlayLayerRef.current?.attachTo(set.price);
    levelsLayerRef.current?.attachTo(set.price);
    tradesLayerRef.current?.attachTo(set.price);
    // Reset the live-tick baseline to the fresh authoritative last candle —
    // this is what reconciles any in-progress live ticks with the server data.
    lastMergedCandleRef.current = drawn[drawn.length - 1] ?? null;

    const times = drawn.map((c) => c.time);
    drawnTimesRef.current = times;
    spacingRef.current = barSpacing(times);
    let target: LogicalRange | null = null;
    // Whether the view set leaves room past the last bar for the values ahead (#177).
    let leavesRoom = false;
    const pending = pendingViewRef.current;
    if (replayRef.current.mode === "replaying" && !pending && prevRange && prevTimes.length > 0 && prevTimes[0] === times[0]) {
      // Replayed bars hidden, or shown a step at a time, at the end (#170): the view stays where
      // it is, following them once they reach its right edge. The library applies a view on its
      // next frame, which a step can come before (a background tab has none), so the one set last
      // is carried on until then.
      // Started from a view leaving room for the values ahead (#177), from the bars it shows.
      const start = replaySetRef.current ?? (roomViewRef.current ? withoutRoomAhead(prevRange, prevTimes.length) : prevRange);
      target = replayRange(start, prevTimes.length, times.length);
      replaySetRef.current = target;
    } else if (!userMovedRef.current && stateRef.current.view === null) {
      // A zoom preset: its window's span.
      target = candles ? presetRange(candles, times) : null;
      leavesRoom = true;
    } else if (pending) {
      target = rangeOf(pending, times);
      // A view following the newest bar is shown with the room, as when it was saved (#183): a
      // saved one, or a Bar Interval's pick that reached the last bar (#184).
      leavesRoom = pendingRoomRef.current || "latest" in pending;
      if (needsOlderFor(pending, times) && !older.exhausted) {
        loadOlderRef.current();
      } else {
        pendingViewRef.current = null;
        pendingRoomRef.current = false;
        // Saved as it ended up: a span reaching the newest bar follows it from now on.
        saveViewSoon();
      }
    } else if (prevRange && prevTimes.length > 0) {
      target = carriedRange(prevRange, prevTimes, times);
      leavesRoom = roomViewRef.current !== null;
    }
    if (target && leavesRoom) target = withRoomAhead(target, times.length, aheadRef.current);
    roomViewRef.current = target && leavesRoom ? { from: target.from } : null;
    if (target) {
      userDrivingRef.current = false;
      timeScale.setVisibleLogicalRange(target);
    }
    set.setView(timeScale.getVisibleLogicalRange());
  }, [drawn, structureKey, showExtended, state.chartType, candles, older.exhausted, presetNonce, saveViewSoon, showDrawings]);

  // The compared symbols' lines, added and removed with the list, and drawn again over new bars or
  // a rebuilt price series (whose own price format the comparison sets again). With none left the
  // price scale is the price's again.
  useEffect(() => {
    const chart = chartRef.current;
    if (!chart || !priceSeries) return;
    const lines = compareLinesRef.current;
    // A rebuilt price series (another chart type, other Indicators) is added after the lines; they
    // are added again over it, so they stay drawn over the candles. Each carries the percent format
    // too, since the scale labels by its first-added series.
    const rebuilt = compareOverRef.current !== priceSeries;
    compareOverRef.current = priceSeries;
    for (const [s, line] of lines) {
      if (!rebuilt && compareSymbols.includes(s)) continue;
      chart.removeSeries(line);
      lines.delete(s);
    }
    for (const s of compareSymbols) {
      const line = lines.get(s) ?? chart.addSeries(LineSeries, { lineWidth: 2, priceLineVisible: false, lastValueVisible: true });
      line.applyOptions({ color: compareColor(allCompared, s), title: s });
      lines.set(s, line);
    }
    if (lines.size > 0) {
      rebaseRef.current(true);
    } else if (compareBaseRef.current !== null) {
      priceSeries.applyOptions({ priceFormat: PRICE_FORMAT });
      compareBaseRef.current = null;
      setCompareBase(null);
    }
  }, [compareSymbols, allCompared, aligned, priceSeries, drawn]);

  // Each active Price Alert (#165) is a dashed amber line at each price it watches (#200), drawn again when the
  // series are rebuilt (which takes the old lines with them) or the alerts change.
  const alertLines = useMemo(() => chartAlertLines(symbolAlerts?.alerts), [symbolAlerts]);
  useEffect(() => {
    if (!priceSeries) return;
    const lines = alertLines.map((a) =>
      priceSeries.createPriceLine({
        price: a.price,
        color: "#ffb020",
        lineWidth: 1,
        lineStyle: 2,
        axisLabelVisible: true,
        title: "Alert",
      })
    );
    return () => {
      for (const line of lines) {
        try {
          priceSeries.removePriceLine(line);
        } catch {
          // The series went first, with its lines.
        }
      }
    };
  }, [priceSeries, alertLines]);

  // The Indicators' values, set after the series above are (re)built: on new bars, new
  // parameters and each live tick's calculation.
  useEffect(() => {
    seriesRef.current?.setIndicators(drawn, indicatorValues);
  }, [drawn, indicatorValues, structureKey, hasBars]);

  // The code's view at the last bar leaves room for the values ahead of it as they arrive or
  // change (#177), set after them: the library, given values past a last bar in view, moves the
  // view on with them.
  useEffect(() => {
    const roomView = roomViewRef.current;
    const chart = chartRef.current;
    if (!roomView || !chart || pendingViewRef.current || replayRef.current.mode === "replaying") return;
    const count = drawnTimesRef.current.length;
    const target = withRoomAhead(withoutRoomAhead({ from: roomView.from, to: count }, count), count, aheadBars);
    const now = chart.timeScale().getVisibleLogicalRange();
    if (!(target.to > target.from) || (now && now.from === target.from && now.to === target.to)) return;
    userDrivingRef.current = false;
    chart.timeScale().setVisibleLogicalRange(target);
  }, [indicatorValues, aheadBars, hasBars]);

  // The volume profile, drawn again after the series above are (re)built, over new bars and with new settings.
  useEffect(() => drawProfileRef.current(), [state.volumeProfile.on, state.volumeProfile.rows, priceSeries, drawn, hasBars]);
  // The TPO's days, placed among the drawn bars, after the series above are (re)built.
  useEffect(() => {
    const layer = tpoLayerRef.current;
    if (!layer || !priceSeries) return;
    if (!tpoShown) {
      layer.setPlacements([]);
      layer.detach();
      return;
    }
    layer.attachTo(priceSeries);
    layer.setPlacements(
      tpoPlacements(
        profiles,
        drawn.map((c) => c.time)
      )
    );
  }, [tpoShown, profiles, priceSeries, drawn, hasBars]);
  // The order and position lines, on the price series after it is (re)built; none, off it.
  const shownBrokerLines = linesShown;
  useEffect(() => {
    const layer = brokerLinesLayerRef.current;
    if (!layer || !priceSeries) return;
    layer.setLines(shownBrokerLines);
    if (shownBrokerLines.length === 0) layer.detach();
    else layer.attachTo(priceSeries);
  }, [shownBrokerLines, priceSeries, hasBars]);

  // The Chart Overlays' markers, set after the series above are (re)built.
  useEffect(() => {
    const layer = overlayLayerRef.current;
    layer?.setGroups(overlayGroups);
    // A marker whose details show keeps them over new bars or events, where it is now.
    setOverlayTip((prev) => {
      const spot = prev && layer?.spots().find((s) => s.group.id === prev.spot.group.id);
      return prev && spot ? { spot, pinned: prev.pinned } : null;
    });
  }, [overlayGroups, structureKey, hasBars]);
  useEffect(() => {
    overlayLayerRef.current?.setHovered(overlayTip?.spot.group.id ?? null);
  }, [overlayTip]);
  // The levels Overlays' lines and bands, set after the series above are (re)built, and their past
  // days' steps (#195) placed among the drawn bars.
  useEffect(() => {
    levelsLayerRef.current?.setLevels(
      shownLevels,
      drawn.map((c) => c.time)
    );
  }, [shownLevels, drawn, structureKey, hasBars]);

  // A Backtest's trades (#205), set after the series above are (re)built; the one picked last in
  // the report drawn in amber.
  useEffect(() => {
    tradesLayerRef.current?.setMarks(tradeMarks);
  }, [tradeMarks, structureKey, hasBars]);
  const focusedTrade = focusOfShown?.tradeId ?? null;
  useEffect(() => {
    tradesLayerRef.current?.setFocused(focusedTrade);
  }, [focusedTrade, hasBars]);
  // A trade picked in the report is scrolled to, keeping the zoom: centred where it fits, else its
  // entry near the left edge. One whose entry is before the bars loaded loads older bars until it
  // is among them; on intraday bars, whose every bar would have to be loaded back to it, the chart
  // goes to the Backtest's own 1D Bar Interval instead (with the Link Group's other charts, where
  // they share it). The Bar Interval changes for nothing else.
  useEffect(() => {
    const chart = chartRef.current;
    if (pendingTrade === null || !chart || drawn.length === 0) return;
    const trade = pendingTrade.symbol === symbol ? shownBacktest?.trades.find((t) => t.id === pendingTrade.id) : undefined;
    if (!trade || !tradesOn) {
      setPendingTrade(null);
      return;
    }
    const times = drawn.map((c) => c.time);
    if (entryBeforeBars(trade, times)) {
      if (hasIntradayBars(drawn)) chooseIntervalRef.current("1D");
      else if (!older.exhausted) loadOlderRef.current();
      else setPendingTrade(null);
      return;
    }
    setPendingTrade(null);
    const mark = tradeMarker(times, shownBacktest!.lastBar, Date.now() / 1000)(trade);
    // Its entry is after the bars a replay shows.
    if (mark.entry === null) return;
    const target = tradeRange(mark.entry, mark.exit, chart.timeScale().getVisibleLogicalRange(), times.length);
    userMovedRef.current = true;
    userDrivingRef.current = false;
    pendingViewRef.current = null;
    pendingRoomRef.current = false;
    roomViewRef.current = null;
    setOverlayTip(null);
    chart.timeScale().setVisibleLogicalRange(target);
    saveViewSoon();
  }, [pendingTrade, symbol, drawn, shownBacktest, tradesOn, older.exhausted, saveViewSoon]);

  // A marker's events show while the pointer is over it, and from a tap or click until the next
  // one elsewhere.
  useEffect(() => {
    const el = containerRef.current;
    if (!el || !hasBars) return;
    const hit = (e: PointerEvent | MouseEvent, touch: boolean) => {
      const box = el.getBoundingClientRect();
      const spots = overlayLayerRef.current?.spots() ?? [];
      return markerAt(spots, { x: e.clientX - box.left, y: e.clientY - box.top }, touch ? MARKER_TOLERANCE.touch : MARKER_TOLERANCE.mouse);
    };
    const onMove = (e: PointerEvent) => {
      if (e.pointerType !== "mouse" || e.buttons) return;
      const spot = hit(e, false);
      setOverlayTip((prev) => {
        if (prev?.pinned) return prev;
        if (!spot) return null;
        return prev?.spot.group.id === spot.group.id ? prev : { spot, pinned: false };
      });
    };
    const onLeave = () => setOverlayTip((prev) => (prev?.pinned ? prev : null));
    const onClick = (e: MouseEvent) => {
      const spot = hit(e, (e as PointerEvent).pointerType === "touch");
      setOverlayTip(spot ? { spot, pinned: true } : null);
    };
    el.addEventListener("pointermove", onMove);
    el.addEventListener("pointerleave", onLeave);
    el.addEventListener("click", onClick);
    return () => {
      el.removeEventListener("pointermove", onMove);
      el.removeEventListener("pointerleave", onLeave);
      el.removeEventListener("click", onClick);
    };
  }, [hasBars]);

  // Lightweight live-tick: merges the fast-polled quote price into the last
  // candle in place via series.update(), without rebuilding the whole chart.
  // Runs only while the chart ticks live (useLivePrice is disabled otherwise, so livePrice won't change),
  // and only in `core`: quotes carry the regular-market price only (eodgooch/OpenTerminal#216).
  useEffect(() => {
    const series = seriesRef.current?.price;
    const baseline = lastMergedCandleRef.current;
    const equitySession = marketSession(new Date()).equity;
    if (replayRef.current.mode === "replaying") return;
    if (!shouldApplyLiveTick({ equitySession, range, interval, lastCandle: baseline, price: livePrice, signed: spread })) return;

    const merged = applyLiveTick(baseline as Candle, livePrice as number);
    lastMergedCandleRef.current = merged;
    // The Indicators are calculated again over it, so they tick with the price (#162).
    setLiveBar({ drawn: drawnRef.current, bar: merged });

    // Only the last bar is drawn again, as the chart type draws it (a Heikin Ashi bar from the one before).
    if (series) {
      const ticked = [...drawnRef.current.filter((c) => c.time < merged.time), merged];
      seriesRef.current?.tick(ticked);
      // The volume profile takes in the live bar's new high or low too.
      tickedBarsRef.current = { drawn: drawnRef.current, bars: ticked };
      drawProfileRef.current();
    }

    // Keep the legend's OHLCV readout live too, but only while it's showing
    // the last candle (default view, or crosshair resting on it) — don't
    // clobber the legend while the user is hovering an earlier candle.
    setLegend((prev) => (prev && prev.time === merged.time ? merged : prev));
  }, [livePrice, range, interval, liveTickNonce, spread]);

  // ---- bar replay (#170): picking its start bar, playing it, leaving it ----
  /** Replays from the drawn bar at `time`: it and every bar before it are shown. */
  const startReplay = (time: number) => {
    // The live bar's ticks are the live chart's, not the replay's.
    setLiveBar(null);
    tickedBarsRef.current = null;
    setOverlayTip(null);
    dispatchReplay({ type: "start", time });
  };
  const startReplayRef = useRef(startReplay);
  startReplayRef.current = startReplay;
  /** Back to the live chart, its saved view shown again as on a reload. */
  const exitReplay = () => {
    if (replayRef.current.mode === "replaying") {
      // The quote held now is merged at once, though it may not move again for a while.
      setLiveTickNonce((n) => n + 1);
      pendingViewRef.current = stateRef.current.view;
      pendingRoomRef.current = false;
      userMovedRef.current = stateRef.current.view !== null;
      setPresetNonce((n) => n + 1);
    }
    setOverlayTip(null);
    dispatchReplay({ type: "exit" });
  };
  // Picking: a click on the chart (not the end of a drag) replays from the bar under it. The
  // Drawing tool picked is put aside first, so the click doesn't place a Drawing as well (#178).
  const pickReplayStart = () => {
    drawings.pickTool(null);
    dispatchReplay({ type: "pick" });
  };
  const picking = replay.mode === "picking";
  // A Drawing tool picked meanwhile takes the clicks again: the picking is given up for it.
  useEffect(() => {
    if (picking && drawings.tool) dispatchReplay({ type: "exit" });
  }, [picking, drawings.tool, dispatchReplay]);
  useEffect(() => {
    const el = containerRef.current;
    if (!el || !hasBars || !picking) return;
    let down: { x: number; y: number } | null = null;
    const onDown = (e: PointerEvent) => {
      down = { x: e.clientX, y: e.clientY };
    };
    const onClick = (e: MouseEvent) => {
      const chart = chartRef.current;
      const times = liveTimesRef.current;
      if (!chart || times.length === 0) return;
      if (down && Math.hypot(e.clientX - down.x, e.clientY - down.y) > 5) return;
      const logical = chart.timeScale().coordinateToLogical(e.clientX - el.getBoundingClientRect().left);
      if (logical === null) return;
      startReplayRef.current(times[Math.min(times.length - 1, Math.max(0, Math.round(logical)))]);
    };
    el.addEventListener("pointerdown", onDown);
    el.addEventListener("click", onClick);
    return () => {
      el.removeEventListener("pointerdown", onDown);
      el.removeEventListener("click", onClick);
    };
  }, [hasBars, picking]);
  // Playing: a bar on at the chosen speed, until the last bar or a pause.
  const playing = replay.mode === "replaying" && replay.playing;
  const speed: ReplaySpeed = replay.mode === "replaying" ? replay.speed : 1;
  useEffect(() => (playing ? playReplay(speed, () => dispatchReplay({ type: "step" })) : undefined), [playing, speed, dispatchReplay]);

  // ---- the User's choices ----
  const choosePreset = (w: (typeof CHART_WINDOWS)[number]) => {
    userMovedRef.current = false;
    pendingViewRef.current = null;
    pendingRoomRef.current = false;
    setPresetNonce((n) => n + 1);
    // A preset's Bar Interval is the group's too, while its charts share one (#167).
    if (group && sync?.interval) setLinkInterval(group, WINDOW_INTERVAL[w]);
    save(pickPreset(state, w));
  };
  /** A Bar Interval picked here, or (`fromGroup`) by another chart of the group sharing it. */
  const chooseInterval = (interval: string, fromGroup = false) => {
    const current = stateRef.current;
    if (interval === current.interval) return;
    if (!fromGroup && group && sync?.interval) setLinkInterval(group, interval);
    // Keep what is in view, as bar times since the new interval's bars are others. One reaching
    // the last bar follows it, saved so at once (#184). During a replay it is kept as a span of
    // times: its last bar is the replay's, and nothing is saved until it ends.
    const r = chartRef.current?.timeScale().getVisibleLogicalRange();
    const times = drawnTimesRef.current;
    const keep = replayRef.current.mode === "replaying" ? spanOf : pickedViewOf;
    const view: ChartView | null = r ? keep(r, times) : null;
    const next = pickInterval(current, interval, view);
    pendingViewRef.current = next.view;
    // One reaching the last bar leaves room past it again, over the new interval's bars (#177).
    pendingRoomRef.current = !!r && atLatest(r, times.length);
    userMovedRef.current = next.view !== null;
    if (next.view === null) setPresetNonce((n) => n + 1);
    save(next);
  };
  // The group's Bar Interval, picked on another of its charts (or this one joining it), is
  // picked here too, keeping this chart's own span in view.
  const chooseIntervalRef = useRef(chooseInterval);
  chooseIntervalRef.current = chooseInterval;
  useEffect(() => {
    if (groupInterval && groupInterval !== state.interval) chooseIntervalRef.current(groupInterval, true);
  }, [groupInterval, state.interval]);
  // For the whole link group (#167), or this chart's own symbol in none.
  const pickSymbol = (s: string) => pickWidgetSymbol(widget.id, s);

  /** The price at a point on the price pane, or null off it (an Indicator's pane, the scales). */
  const priceAt = (at: { x: number; y: number } | null): number | null => {
    const chart = chartRef.current;
    if (at === null || !priceSeries || !chart) return null;
    const height = chart.panes()[0]?.getHeight() ?? 0;
    if (at.x < 0 || at.y < 0 || at.x > chart.timeScale().width() || at.y > height) return null;
    const y = at.y;
    const price = priceSeries.coordinateToPrice(y);
    // A Spread's value (#211) may be 0 or less, so its alert's price may be too.
    return price === null || !Number.isFinite(price) || (!spread && price <= 0) ? null : roundAlertPrice(price);
  };
  // A Price Alert is set at the real price, in replay too.
  const lastClose = liveDrawn.at(-1)?.close ?? null;

  // Typing a symbol while the chart is focused opens the symbol search with that key.
  const onChartKey = (e: React.KeyboardEvent) => {
    if (search.open || compareOpen) return;
    // Shift+Right steps a replay on a bar, as TradingView's does.
    if (replaying && e.shiftKey && !e.ctrlKey && !e.metaKey && !e.altKey && e.key === "ArrowRight" && !(e.target as HTMLElement).closest("input, select, textarea")) {
      e.preventDefault();
      dispatchReplay({ type: "step" });
      return;
    }
    // Drawings' keys first: Alt+T, Alt+H, Delete, Escape, Ctrl+Z and Ctrl+Shift+Z (#160).
    if (drawings.onKey(e)) return;
    // Escape then leaves a replay, or the picking of its start bar, as Exit replay does (#178). An
    // open menu took the key before it got here; restoring a maximized chart waits for the next one.
    // On the replay bar's speed select too, unlike the keys above, as it is the replay's own.
    if (e.key === "Escape" && replay.mode !== "off" && !e.ctrlKey && !e.metaKey && !e.altKey && !e.shiftKey && !(e.target as HTMLElement).closest("input, textarea")) {
      e.preventDefault();
      exitReplay();
      return;
    }
    // Alt+A (#165): a new Price Alert on the selected line Drawing (#166), else at the pointer's
    // price, else at the last close.
    if (e.altKey && !e.ctrlKey && !e.metaKey && e.code === "KeyA" && !(e.target as HTMLElement).closest("input, select, textarea")) {
      e.preventDefault();
      const selected = drawings.selected;
      if (drawings.deleting) return;
      if (selected && canCarryAlert(selected)) {
        setAlertRequest({ drawing: selected, nonce: Date.now() });
        return;
      }
      const price = priceAt(pointerRef.current) ?? lastClose;
      if (price !== null) setAlertRequest({ price, nonce: Date.now() });
      return;
    }
    if (e.ctrlKey || e.metaKey || e.altKey) return;
    if ((e.target as HTMLElement).closest("input, select, textarea")) return;
    if (!/^[a-z0-9^]$/i.test(e.key)) return;
    e.preventDefault();
    setSearch({ open: true, with: e.key.toUpperCase() });
  };

  // The legend's comparison (#168): each symbol's change from the base bar to the legend's bar.
  const comparePercents = useMemo(() => {
    if (!legend || compareSymbols.length === 0) return null;
    const at = drawn.findIndex((c) => c.time === legend.time);
    const base = compareBase !== null && compareBase < drawn.length ? compareBase : 0;
    const own = formatPercent(percentFrom(legend.close, drawn[base]?.close));
    const rows = compareSymbols.map((s) => {
      const closes = aligned.get(s) ?? [];
      const error = compared.get(s)?.error;
      return {
        symbol: s,
        color: compareColor(allCompared, s),
        value: formatPercent(error || at < 0 ? null : percentFrom(closes[at], baseClose(closes, base))),
        title: error ? error.message : undefined,
      };
    });
    return { own, rows };
  }, [legend, compareSymbols, drawn, compareBase, aligned, compared, allCompared]);

  // The legend's OHLC is the bar drawn under the crosshair: on a Heikin Ashi chart, its Heikin Ashi
  // bar (the live one worked out from the bar before); its volume, and everything else, the real bar's.
  const haBars = useMemo(() => (state.chartType === "heikinAshi" ? heikinAshi(drawn) : null), [state.chartType, drawn]);
  const legendBar = useMemo(() => {
    if (!legend || !haBars) return legend;
    const at = drawn.findIndex((c) => c.time === legend.time);
    return at < 0 ? legend : nextHeikinAshi(at > 0 ? haBars[at - 1] : undefined, legend);
  }, [legend, haBars, drawn]);

  const preset = activePreset(state);
  // What the bars really are, which isn't always the picked interval (VIX, crypto's 6M).
  const shownLabel = useMemo(() => shownIntervalLabel(drawn.map((c) => c.time), state.interval), [drawn, state.interval]);

  // The top bar's CSV (#206): every drawn bar, scrolled back to or not, the live one as the quote
  // has moved it, the real bars whatever the Chart Type, with the Indicators' values drawn.
  const downloadCsv = () => {
    const rows = calculationBars([], drawn, liveLast);
    if (rows.length === 0) return;
    const blob = new Blob([chartCsv(rows, copies, indicatorValues)], { type: "text/csv;charset=utf-8" });
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = chartCsvFileName(symbol, shownLabel, new Date());
    document.body.appendChild(a);
    a.click();
    a.remove();
    setTimeout(() => URL.revokeObjectURL(url), 0);
  };
  return (
    <div className="chart-widget flex flex-col h-full" tabIndex={0} onKeyDown={onChartKey} aria-label={`${symbol} chart`}>
      <div className="chart-bar">
        <ChartSymbolSearch
          symbol={symbol}
          open={search.open}
          openWith={search.with}
          onOpen={() => setSearch({ open: true, with: "" })}
          onClose={() => setSearch({ open: false, with: "" })}
          onPick={pickSymbol}
          spreads
        />
        <ChartSymbolSearch
          symbol={symbol}
          label="+ Compare"
          title={state.compare.length >= MAX_COMPARED ? `At most ${MAX_COMPARED} symbols are compared` : "Compare another symbol, as percent change"}
          inputLabel="Compare symbol"
          disabled={state.compare.length >= MAX_COMPARED}
          open={compareOpen}
          openWith=""
          onOpen={() => setCompareOpen(true)}
          onClose={() => setCompareOpen(false)}
          onPick={(s) => {
            if (s !== symbol) save(addCompare(stateRef.current, s));
          }}
        />
        <span className="chart-sep" />
        <div className="chart-group" role="group" aria-label="Bar Interval">
          {BAR_INTERVALS.map((i) => (
            <button
              key={i}
              type="button"
              className={`chart-btn ${state.interval === i ? "active" : ""}`}
              aria-pressed={state.interval === i}
              title={`${i} bars`}
              onClick={() => chooseInterval(i)}
            >
              {i}
            </button>
          ))}
          {isCustomInterval(state.interval) && (
            <button type="button" className="chart-btn active" aria-pressed title={`${state.interval} bars`}>
              {state.interval}
            </button>
          )}
          <CustomIntervalInput onPick={(i) => chooseInterval(i)} />
        </div>
        <span className="chart-sep" />
        <select
          className="chart-select"
          aria-label="Chart type"
          value={state.chartType}
          onChange={(e) => save({ ...state, chartType: e.target.value as ChartType })}
        >
          {CHART_TYPES.map((t) => (
            <option key={t} value={t}>
              {CHART_TYPE_LABEL[t]}
            </option>
          ))}
        </select>
        <button
          type="button"
          className={`chart-btn ${state.volumeProfile.on ? "active" : ""}`}
          aria-pressed={state.volumeProfile.on}
          aria-label="Volume profile"
          title="Visible-range volume volumeProfile: volume by price over the bars in view"
          onClick={() => save({ ...state, volumeProfile: { ...state.volumeProfile, on: !state.volumeProfile.on } })}
        >
          VP
        </button>
        {state.volumeProfile.on && (
          <ProfileRowsInput rows={state.volumeProfile.rows} onChange={(rows) => save({ ...stateRef.current, volumeProfile: { ...stateRef.current.volumeProfile, rows } })} />
        )}
        {tpoOffered && (
          <button
            type="button"
            className={`chart-btn ${state.tpo ? "active" : ""}`}
            aria-pressed={state.tpo}
            aria-label="TPO"
            title={tpoError ? `TPO: ${tpoError}` : "TPO (market profile): each day's half hours of regular hours by price, lettered A, B, C..., with the point of control and the 70% value area"}
            onClick={() => save({ ...stateRef.current, tpo: !stateRef.current.tpo })}
          >
            TPO
          </button>
        )}
        <ChartIndicatorsDialog
          copies={state.indicators}
          paneSizes={state.paneSizes}
          infos={indicatorInfos}
          listError={indicatorsError ? (indicatorsError as Error).message : null}
          onAdd={(info) => save(addIndicator(state, info))}
          onChange={(id, change) => save(updateIndicator(state, id, change))}
          onRemove={(id) => save(removeIndicator(state, id))}
          onAlert={(copyId, onPrice) => setAlertRequest({ indicator: { copyId, onPrice }, nonce: Date.now() })}
          onApplyTemplate={(next) => save({ ...stateRef.current, ...next })}
        />
        <ChartAlertsMenu
          symbol={symbol}
          interval={state.interval}
          lastPrice={lastClose}
          alerts={symbolAlerts?.alerts}
          allHours={symbolAlerts?.allHours ?? false}
          request={alertRequest}
          indicatorLines={indicatorLines}
          ext={showExtended}
        />
        {!spread && (
          <ChartOverlaysMenu
            on={state.overlays}
            infos={overlayInfos}
            listError={overlaysError ? (overlaysError as Error).message : null}
            errors={overlayErrors}
            onToggle={(key) => save(toggleOverlay(state, key))}
            settings={(key) => overlaySettings(state, key)}
            levels={levelAnswers}
            onTogglePart={(key, part) => save(toggleOverlayPart(state, key, part))}
            onChoose={(key, choice) => save(setOverlayChoice(state, key, choice))}
          />
        )}
        {brokerLinesOffered && brokerLinesResult.linked && (
          <button
            type="button"
            className={`chart-btn ${state.brokerLines ? "active" : ""}`}
            aria-pressed={state.brokerLines}
            aria-label="Orders and positions"
            title={
              brokerLinesResult.error
                ? `Orders and positions: ${brokerLinesResult.error}`
                : `Your working orders and open positions in ${symbol} from your Linked Portfolios, as lines on this chart`
            }
            onClick={() => save({ ...stateRef.current, brokerLines: !stateRef.current.brokerLines })}
          >
            Orders
          </button>
        )}
        {shownBacktest && (
          <button
            type="button"
            className={`chart-btn ${state.backtestTrades ? "active" : ""}`}
            aria-pressed={state.backtestTrades}
            aria-label="Backtest trades"
            title={`The Backtest's ${shownBacktest.trades.length} ${shownBacktest.side} trade${shownBacktest.trades.length === 1 ? "" : "s"} on ${symbol}, marked on this chart`}
            onClick={() => save({ ...stateRef.current, backtestTrades: !stateRef.current.backtestTrades })}
          >
            Trades
          </button>
        )}
        <button
          type="button"
          className={`chart-btn ${replay.mode !== "off" ? "active" : ""}`}
          aria-pressed={replay.mode !== "off"}
          title={replay.mode === "off" ? "Bar replay: pick a bar, then step or play on from it" : "Leave the replay for the live chart"}
          onClick={() => (replay.mode === "off" ? pickReplayStart() : exitReplay())}
        >
          Replay
        </button>
        {EXT_RANGES.has(range) && (
          <button
            type="button"
            className={`chart-btn ${state.ext ? "active" : ""}`}
            onClick={() => save({ ...state, ext: !state.ext })}
            title="Show extended-hours bars (dimmed); indicators then include them"
            aria-pressed={state.ext}
          >
            EXT
          </button>
        )}
        <button
          type="button"
          className="chart-btn"
          aria-label="Download CSV"
          title="Download every loaded bar, with each Indicator's values, as CSV"
          disabled={drawn.length === 0}
          onClick={downloadCsv}
        >
          CSV
        </button>
        <span className="chart-status">
          {drawingsSaveError && (
            <span className="amber" title={drawingsSaveError}>
              Drawings not saved
            </span>
          )}
          {drawingAlertError && (
            <span className="amber" title={drawingAlertError}>
              Alert not restored
            </span>
          )}
          {asOf && (
            <span className="amber" title="Every data provider is failing; showing stored bars">
              {asOf}
            </span>
          )}
          {picking && <span className="amber">Click a bar to replay from</span>}
          {replaying ? (
            <span title="Bar replay: no bar after the replay point is shown">
              ● REPLAY
            </span>
          ) : (
            freshness && <span className={freshnessLabel[freshness].className}>{freshnessLabel[freshness].text}</span>
          )}
        </span>
        <button
          type="button"
          className="chart-btn chart-maximize"
          aria-pressed={maximized}
          title={maximized ? "Restore the grid (Esc)" : "Maximize the chart"}
          onClick={() => setMaximizedWidget(maximized ? null : widget.id)}
        >
          {maximized ? "Restore" : "Maximize"}
        </button>
      </div>
      {/* A symbol whose sources serve no 1m bars (#159) is said so, not drawn as an empty pane. */}
      {error instanceof HistoryError && error.code === NO_INTERVAL_BARS_CODE ? (
        <div className="p-2 dim">
          None of {symbol}&apos;s sources serves {state.interval} Price Bars. Pick another Bar Interval.
        </div>
      ) : (
        error && <div className="p-2 down">Error: {(error as Error).message}</div>
      )}
      {/* An empty window is expected, not an error: YTD before the year's
          first trading bar (eodgooch/OpenTerminal#230). Nothing is drawn, warmup bars included. */}
      {!error && range === "YTD" && candles?.length === 0 && <div className="p-2 dim">No trading yet this year</div>}
      {replayEmpty && (
        <div className="p-2 dim">
          {older.exhausted ? `No ${state.interval} bars before the replay point. Pick another Bar Interval.` : `Loading ${state.interval} bars before the replay point…`}
        </div>
      )}
      <div className="chart-body flex flex-1 min-h-0">
        <ChartDrawingsToolbar drawings={drawings} />
        <div
          className="relative flex-1 min-h-0 min-w-0"
          onPointerMove={(e) => {
            const box = containerRef.current?.getBoundingClientRect();
            pointerRef.current = box ? { x: e.clientX - box.left, y: e.clientY - box.top } : null;
          }}
          onPointerLeave={() => {
            pointerRef.current = null;
          }}
          onContextMenu={(e) => {
            // A right-click on a Drawing is the Drawing's (useChartDrawings); one on a price offers an alert there.
            if (e.defaultPrevented) return;
            const box = containerRef.current?.getBoundingClientRect();
            if (!box) return;
            const price = priceAt({ x: e.clientX - box.left, y: e.clientY - box.top });
            if (price === null) return;
            e.preventDefault();
            setAlertMenu({ x: e.clientX - box.left, y: e.clientY - box.top, price });
          }}
        >
          <ChartDrawingMenu
            drawings={drawings}
            onAlert={(drawing) => setAlertRequest({ drawing, nonce: Date.now() })}
            alertCount={(id) => alertsOnDrawing(symbolAlerts?.alerts, id).length}
          />
          {alertMenu && (
            <ChartPriceMenu
              {...alertMenu}
              symbol={symbol}
              onAdd={() => {
                setAlertRequest({ price: alertMenu.price, nonce: Date.now() });
                setAlertMenu(null);
              }}
              onClose={() => setAlertMenu(null)}
            >
              {ordersOffered && (
                <ChartOrderItems
                  symbol={symbol}
                  price={alertMenu.price}
                  lastPrice={lastClose}
                  onPick={(choice) => {
                    setOrderTicket({ x: alertMenu.x, y: alertMenu.y, form: chartTicketForm(symbol, choice), key: Date.now() });
                    setAlertMenu(null);
                  }}
                />
              )}
            </ChartPriceMenu>
          )}
          {orderTicket && ordersOffered && (
            <ChartOrderTicket key={orderTicket.key} x={orderTicket.x} y={orderTicket.y} form={orderTicket.form} onClose={() => setOrderTicket(null)} />
          )}
          {lineReplace && !lineReplace.answer && (() => {
            const target = guard.target(lineReplace.line.portfolioId);
            if (!target) return null;
            const limits = guard.limitsOf(target.link.brokerId);
            const form = draggedForm(lineReplace.order, replaceFormFor(lineReplace.order, offeredChoices(limits).timeInForce), lineReplace.price);
            if (!form) return null;
            const orders = brokerLinesResult.ordersOf(target.id);
            return (
              <ChartOrderReplace
                key={lineReplace.key}
                x={lineReplace.x}
                y={lineReplace.y}
                target={target}
                order={lineReplace.order}
                limits={limits}
                blocked={guard.blocked(target)}
                gone={!!orders && !orders.some((o) => o.id === lineReplace.order.id)}
                form={form}
                onClose={() => setLineReplace(null)}
                onReplaced={(answer) => setLineReplace((r) => (r ? { ...r, answer } : r))}
              />
            );
          })()}
          {lineReplace?.answer && (
            <ChartReplaceAnswer key={lineReplace.key} x={lineReplace.x} y={lineReplace.y} result={lineReplace.answer} onClose={() => setLineReplace(null)} />
          )}
          {lineNotice && (
            <div className="chart-line-notice" role="status">
              <span>{lineNotice}</span>
              <button type="button" className="chart-order-ticket-close" aria-label="Dismiss" onClick={() => setLineNotice(null)}>
                ✕
              </button>
            </div>
          )}
          {legend && legendBar && (
            <div className="chart-legend">
              <div className="chart-legend-row">
                <span className="chart-legend-symbol">{symbol}</span>
                <span className="chart-legend-interval">{shownLabel}</span>
                {haBars && (
                  <span className="chart-legend-interval" title="Heikin Ashi values">
                    HA
                  </span>
                )}
                <span>O <b>{fmt(legendBar.open)}</b></span>
                <span>H <b className="up">{fmt(legendBar.high)}</b></span>
                <span>L <b className="down">{fmt(legendBar.low)}</b></span>
                <span>C <b className={legendBar.close >= legendBar.open ? "up" : "down"}>{fmt(legendBar.close)}</b></span>
                <span>Vol <b>{fmtBig(legend.volume)}</b></span>
                {comparePercents && <b className="chart-legend-percent">{comparePercents.own}</b>}
              </div>
              {comparePercents?.rows.map((r) => (
                <div key={r.symbol} className="chart-legend-row chart-legend-compare">
                  <span className="chart-legend-swatch" style={{ background: r.color }} />
                  <span className="chart-legend-symbol">{r.symbol}</span>
                  <b style={{ color: r.color }} title={r.title}>
                    {r.value}
                  </b>
                  <button
                    type="button"
                    className="chart-legend-remove"
                    aria-label={`Stop comparing ${r.symbol}`}
                    title={`Stop comparing ${r.symbol}`}
                    onClick={() => save(removeCompare(stateRef.current, r.symbol))}
                  >
                    ×
                  </button>
                </div>
              ))}
              {levelOverlays.map((info) => {
                const answer = levelAnswers.get(info.key);
                const shown = drawnByOverlay.get(info.key);
                return answer && shown ? <LevelsLegendRow key={info.key} name={info.name} color={info.color} answer={answer} shown={shown} /> : null;
              })}
              {indicatorRows.length > 0 && (
                <div className="chart-legend-row">
                  {indicatorRows.map((r) => (
                    <span key={r.id} title={r.title}>
                      {r.label} <b style={{ color: r.color }}>{r.value}</b>
                    </span>
                  ))}
                </div>
              )}
            </div>
          )}
          <div ref={containerRef} className="w-full h-full chart-canvas" />
          {overlayTip && <OverlayTip spot={overlayTip.spot} />}
        </div>
      </div>
      <div className="chart-bar chart-presets" role="group" aria-label="Chart Window">
        {CHART_WINDOWS.map((w) => (
          <button
            key={w}
            type="button"
            className={`chart-btn ${preset === w ? "active" : ""}`}
            aria-pressed={preset === w}
            title={`Zoom to ${w}`}
            onClick={() => choosePreset(w)}
          >
            {w}
          </button>
        ))}
        {replaying && (
          <div className="chart-replay" role="group" aria-label="Replay">
            <button
              type="button"
              className={`chart-btn ${playing ? "active" : ""}`}
              aria-pressed={playing}
              title={playing ? "Pause the replay" : "Play the replay on"}
              onClick={() => dispatchReplay({ type: playing ? "pause" : "play" })}
            >
              {playing ? "Pause" : "Play"}
            </button>
            <button type="button" className="chart-btn" title="Step forward one bar (Shift+Right)" onClick={() => dispatchReplay({ type: "step" })}>
              Step
            </button>
            <select
              className="chart-select"
              aria-label="Replay speed"
              title="Bars a second while playing"
              value={speed}
              onChange={(e) => dispatchReplay({ type: "speed", speed: Number(e.target.value) as ReplaySpeed })}
            >
              {REPLAY_SPEEDS.map((s) => (
                <option key={s} value={s}>
                  {s}×
                </option>
              ))}
            </select>
            <button type="button" className="chart-btn" title="Leave the replay for the live chart (Escape)" onClick={exitReplay}>
              Exit replay
            </button>
          </div>
        )}
      </div>
    </div>
  );
}

/** A typed Bar Interval (#207): picked on Enter once it reads as one (`3m`, `2h`, `2D`, `3W`), the
 * field then cleared; one that doesn't is marked and says what an interval may be. */
function CustomIntervalInput({ onPick }: { onPick: (interval: string) => void }) {
  const [draft, setDraft] = useState("");
  const [invalid, setInvalid] = useState(false);
  return (
    <input
      className="chart-select chart-interval-input"
      type="text"
      aria-label="Custom Bar Interval"
      aria-invalid={invalid}
      placeholder="3m"
      title={invalid ? `Not a Bar Interval. ${BAR_INTERVAL_RULE}` : `Type a Bar Interval and press Enter. ${BAR_INTERVAL_RULE}`}
      value={draft}
      maxLength={6}
      onChange={(e) => {
        setDraft(e.target.value);
        setInvalid(false);
      }}
      onKeyDown={(e) => {
        if (e.key === "Escape") {
          setDraft("");
          setInvalid(false);
        }
        if (e.key !== "Enter") return;
        const parsed = parseBarInterval(draft);
        if (!parsed) {
          setInvalid(true);
          return;
        }
        onPick(parsed.name);
        setDraft("");
      }}
      onBlur={() => setInvalid(false)}
    />
  );
}

/** The volume profile's row count: kept as typed, and saved once it is a whole number of rows in
 * bounds; put back to the saved count when the field is left. */
function ProfileRowsInput({ rows, onChange }: { rows: number; onChange: (rows: number) => void }) {
  const [draft, setDraft] = useState(String(rows));
  useEffect(() => setDraft(String(rows)), [rows]);
  return (
    <input
      className="chart-select chart-profile-rows"
      type="number"
      inputMode="numeric"
      min={MIN_PROFILE_ROWS}
      max={MAX_PROFILE_ROWS}
      step={1}
      aria-label="Volume profile rows"
      title={`Volume profile rows (${MIN_PROFILE_ROWS} to ${MAX_PROFILE_ROWS})`}
      value={draft}
      onChange={(e) => {
        setDraft(e.target.value);
        const n = Number(e.target.value);
        if (e.target.value !== "" && Number.isInteger(n) && n === volumeProfileRows(n) && n !== rows) onChange(n);
      }}
      onBlur={() => setDraft(String(rows))}
    />
  );
}

/** One Chart Overlay's events query, as the chart reads it: kept the same between renders while
 * none of the queries changes, so the markers are placed again only when their events change. */
function combineOverlayResults(results: Array<{ data?: ChartOverlayEvent[]; error: Error | null }>) {
  return results.map((r) => ({ data: r.data, error: r.error }));
}

/** The levels queries, as the chart reads them: kept the same between renders while none changes. */
function combineLevelResults(results: Array<{ data?: ChartOverlayLevels; error: Error | null }>) {
  return results.map((r) => ({ data: r.data, error: r.error }));
}

/**
 * A levels Overlay's row in the legend (#192): its name and the value it was worked out at (the
 * expiry), each part it drew (a histogram with a swatch per series, #194), the source it came
 * from with DELAYED or REAL-TIME as the Options widget labels a chain, and why a part has nothing
 * to draw.
 */
function LevelsLegendRow({ name, color, answer, shown }: { name: string; color: string; answer: ChartOverlayLevels; shown: OverlayDrawnLevels }) {
  const parts = [...shown.lines, ...shown.bands];
  return (
    <div className="chart-legend-row chart-legend-levels" data-testid="chart-legend-levels">
      <span className="chart-legend-swatch" style={{ background: color }} />
      <span className="chart-legend-symbol">{name}</span>
      {answer.choice && <span className="chart-legend-interval">{answer.choice}</span>}
      {parts.map((l, i) => (
        <b key={i} style={{ color: l.color }}>
          {l.title}
        </b>
      ))}
      {shown.histograms.map((h, i) => (
        <span key={`histogram-${i}`} className="chart-legend-histogram">
          <b>{h.title}</b>
          {h.series.map((s) => (
            <span key={s.name}>
              <span className="chart-legend-swatch" style={{ background: s.color }} />
              {s.name}
            </span>
          ))}
        </span>
      ))}
      {shown.notes.map((note, i) => (
        <span key={`note-${i}`} className="chart-legend-note">
          {note}
        </span>
      ))}
      {answer.source && (
        <span>
          from {optionChainSourceName(answer.source)} <DelayedTag delayed={answer.delayed} />
        </span>
      )}
    </div>
  );
}

/** When an event happened, as its marker's details say it: its day, or its moment in local time. */
function eventWhen(event: ChartOverlayEvent): string {
  if (event.date !== undefined) return event.date;
  return event.time === undefined ? "" : new Date(event.time * 1000).toLocaleString(undefined, { dateStyle: "medium", timeStyle: "short" });
}

/** A marker's events (#164), over the marker: the overlay's name, then each event's title, when
 * and details, the first few of a crowded bar's and how many more. */
function OverlayTip({ spot }: { spot: MarkerSpot }) {
  const { group } = spot;
  const shown = group.events.slice(0, MAX_SHOWN_EVENTS);
  const more = group.events.length - shown.length;
  return (
    <div
      className="chart-overlay-tip"
      role="tooltip"
      aria-label={`${group.overlay.name} on this bar`}
      style={{ left: spot.x, top: spot.y - spot.r - 6 }}
    >
      <div className="chart-overlay-tip-name" style={{ color: group.overlay.color }}>
        {group.overlay.name}
        {group.ahead ? " (upcoming)" : ""}
      </div>
      {shown.map((event, i) => (
        <div key={i} className="chart-overlay-tip-event">
          <div>
            <b>{event.title}</b> <span className="chart-overlay-tip-when">{eventWhen(event)}</span>
          </div>
          {event.details.map((line, j) => (
            <div key={j}>{line}</div>
          ))}
        </div>
      ))}
      {more > 0 && <div className="chart-overlay-tip-when">and {more} more</div>}
    </div>
  );
}
