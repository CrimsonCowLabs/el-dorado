"use client";

// Dragging a chart's order line to a new price (#216, ADR-0029). The drag only moves the line:
// it sends nothing. Letting go hands the line and its new price to `onDrop`, which opens the
// Order Preview of the replacement (ChartOrderReplace); Escape, or a refusal from `refuse`, gives
// it up and the line goes back. Only an order line is grabbed, never a position line.
//
// lightweight-charts pans on mouse and touch events, so, as with Drawings (useChartDrawings.ts),
// a press on an order line has its mouse and touch events stopped before the chart sees them:
// the chart doesn't pan under the drag. Mouse, pen and touch all arrive as pointer events, so a
// line is dragged by touch too, grabbed from a little further off. The Drawings' own press (a
// tool placing, a Drawing grabbed) comes first: their listener runs in the capture phase and
// marks the press as theirs, and this one, in the bubble phase, leaves such a press alone.
import { useCallback, useEffect, useRef, useState, type RefObject } from "react";
import type { IChartApi, ISeriesApi, SeriesType } from "lightweight-charts";
import { LINE_GRAB, orderLineAt, type BrokerLine } from "../../lib/chartBrokerLines";
import { roundAlertPrice } from "../../lib/priceAlerts";

export type LineDrag = { line: BrokerLine; price: number };

type Press = { line: BrokerLine; downY: number; state: "pressed" | "dragging" | "done"; price: number | null };

export function useOrderLineDrag({
  containerRef,
  chartRef,
  series,
  lines,
  enabled,
  refuse,
  onDrop,
  onRefused,
}: {
  containerRef: RefObject<HTMLElement | null>;
  chartRef: RefObject<IChartApi | null>;
  series: ISeriesApi<SeriesType> | null;
  /** The order and position lines drawn now. */
  lines: readonly BrokerLine[];
  /** Whether lines may be dragged now (an equity's lines on show, no Drawing tool picked, no replay). */
  enabled: boolean;
  /** Why this line can't be moved (the Trading Switch is off, its Broker can't replace), or null when it can. */
  refuse: (line: BrokerLine) => string | null;
  /** Let go at `price`, where the pointer is (`at`, on the chart). */
  onDrop: (line: BrokerLine, price: number, at: { x: number; y: number }) => void;
  onRefused: (why: string) => void;
}): { drag: LineDrag | null; cancel: () => void } {
  const [drag, setDrag] = useState<LineDrag | null>(null);
  const pressRef = useRef<Press | null>(null);
  const live = useRef({ lines, enabled, refuse, onDrop, onRefused, series });
  live.current = { lines, enabled, refuse, onDrop, onRefused, series };
  const cancelRef = useRef(() => {});

  useEffect(() => {
    const el = containerRef.current;
    if (!el) return;
    let owned = false;
    const local = (e: { clientX: number; clientY: number }) => {
      const r = el.getBoundingClientRect();
      return { x: e.clientX - r.left, y: e.clientY - r.top };
    };
    const inPane = (at: { x: number; y: number }) => {
      const chart = chartRef.current;
      if (!chart) return false;
      const height = chart.panes()[0]?.getHeight() ?? 0;
      return at.x >= 0 && at.y >= 0 && at.x <= chart.timeScale().width() && at.y <= height;
    };
    const priceAt = (y: number): number | null => {
      const p = live.current.series?.coordinateToPrice(y);
      if (p == null || !Number.isFinite(p)) return null;
      const rounded = roundAlertPrice(p);
      return rounded > 0 ? rounded : null;
    };

    // While a press is a line's, the chart never hears of it.
    const swallow = (e: Event) => {
      if (owned) e.stopPropagation();
    };
    const swallowed = ["mousedown", "mousemove", "mouseup", "touchstart", "touchmove", "touchend"] as const;

    const give = () => {
      const press = pressRef.current;
      if (press) press.state = "done";
      setDrag(null);
    };
    cancelRef.current = give;
    const release = () => {
      owned = false;
      window.removeEventListener("pointermove", onMove);
      window.removeEventListener("pointerup", onUp);
      window.removeEventListener("pointercancel", onCancel);
      window.removeEventListener("keydown", onKey, true);
    };
    const onMove = (e: PointerEvent) => {
      const press = pressRef.current;
      if (!press || press.state === "done") return;
      const at = local(e);
      if (press.state === "pressed") {
        // A click on a line doesn't move it.
        if (Math.abs(at.y - press.downY) <= LINE_GRAB.dragPx) return;
        const why = live.current.refuse(press.line);
        if (why) {
          press.state = "done";
          live.current.onRefused(why);
          return;
        }
        press.state = "dragging";
      }
      const price = priceAt(at.y);
      if (price === null) return;
      press.price = price;
      setDrag({ line: press.line, price });
    };
    const onUp = (e: PointerEvent) => {
      const press = pressRef.current;
      pressRef.current = null;
      release();
      setDrag(null);
      if (!press || press.state !== "dragging" || press.price === null) return;
      live.current.onDrop(press.line, press.price, local(e));
    };
    const onCancel = () => {
      pressRef.current = null;
      release();
      setDrag(null);
    };
    // Escape gives the drag up; the press stays the line's until it is let go, so the chart doesn't pan on it.
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== "Escape" || pressRef.current?.state !== "dragging") return;
      e.preventDefault();
      e.stopPropagation();
      give();
    };

    const onDown = (e: PointerEvent) => {
      // Taken by a Drawing, or not the main button.
      if (e.defaultPrevented || (e.pointerType === "mouse" && e.button !== 0)) return;
      const { enabled: on, lines: all, series: s } = live.current;
      if (!on || !s) return;
      const at = local(e);
      if (!inPane(at)) return;
      const line = orderLineAt(all, at.y, (p) => s.priceToCoordinate(p), e.pointerType === "touch" ? LINE_GRAB.touch : LINE_GRAB.mouse);
      if (!line) return;
      owned = true;
      // No compatibility mouse events follow, so the chart neither pans nor takes the press.
      e.preventDefault();
      pressRef.current = { line, downY: at.y, state: "pressed", price: null };
      window.addEventListener("pointermove", onMove);
      window.addEventListener("pointerup", onUp);
      window.addEventListener("pointercancel", onCancel);
      window.addEventListener("keydown", onKey, true);
    };
    // A line under the pointer says it can be dragged.
    let cursorSet = false;
    const onHover = (e: PointerEvent) => {
      if (owned || e.buttons) return;
      const { enabled: on, lines: all, series: s } = live.current;
      const at = local(e);
      const over = on && !!s && inPane(at) && !!orderLineAt(all, at.y, (p) => s.priceToCoordinate(p), LINE_GRAB.mouse);
      if (over) {
        el.style.cursor = "ns-resize";
        cursorSet = true;
      } else if (cursorSet) {
        el.style.cursor = "";
        cursorSet = false;
      }
    };

    el.addEventListener("pointerdown", onDown);
    el.addEventListener("pointermove", onHover);
    for (const type of swallowed) el.addEventListener(type, swallow, true);
    return () => {
      release();
      pressRef.current = null;
      el.removeEventListener("pointerdown", onDown);
      el.removeEventListener("pointermove", onHover);
      for (const type of swallowed) el.removeEventListener(type, swallow, true);
    };
  }, [containerRef, chartRef]);

  // Switched off mid-drag (a replay, another symbol, the lines hidden): the drag is given up.
  useEffect(() => {
    if (!enabled) cancelRef.current();
  }, [enabled]);

  const cancel = useCallback(() => cancelRef.current(), []);
  return { drag, cancel };
}
