"use client";

// What the User does with Drawings (#160, #161) on one chart widget: picking a tool, placing, selecting,
// moving by a handle or whole, the keyboard (Alt+T, Alt+H, Delete, Escape, Ctrl+Z, Ctrl+Shift+Z)
// and keeping the symbol's Drawings in step with the server. Mouse, pen and touch all arrive as
// pointer events, so a tablet places and moves Drawings as a mouse does: a tap for each point, or
// a drag for the first two (a parallel channel's third, its width, is a click or tap after).
//
// lightweight-charts pans on mouse and touch events. When a press is the Drawings' (placing, or
// grabbing an unlocked Drawing), its mouse and touch events are stopped before the chart sees
// them, so the chart doesn't pan under the drag; any other press pans the chart as before.
//
// A Drawing with Price Alerts on it (#166) asks, when deleted, whether its alerts go too or are
// kept on the price where the line is; undo and redo carry them along (drawingsStore.ts).
import { useCallback, useEffect, useMemo, useRef, useState, type RefObject } from "react";
import type { IChartApi, ISeriesApi, SeriesType } from "lightweight-charts";
import type { Candle } from "../../lib/api";
import { HIT_TOLERANCE, hitTest, magnetSnap, moveDrawing, moveHandle, type ScreenPoint } from "../../lib/drawingGeometry";
import { newDrawing, TOOLS, type Drawing, type DrawingEdit, type DrawingPoint, type DrawingTool } from "../../lib/drawings";
import { useDrawings, useDrawingsStore, type AlertsOn } from "../../lib/drawingsStore";
import { inputOf, type PriceAlert } from "../../lib/priceAlerts";
import { DrawingsLayer } from "./chartDrawingsLayer";

/** How often an open chart takes another device's Drawings, besides on focus. */
const REFRESH_MS = 60_000;
/** How far a press must travel to count as a drag rather than a click or tap. */
const DRAG_PX = 4;

/** A Drawing being placed, its points past the placed ones at `to`. */
const following = (drawing: Drawing, fixed: number, to: DrawingPoint): Drawing => ({
  ...drawing,
  points: drawing.points.map((p, i) => (i < fixed ? p : to)),
});

type Draft =
  // `fixed` of its points are placed; the rest follow the pointer.
  | { kind: "place"; drawing: Drawing; fixed: number; downAt: ScreenPoint; dragging: boolean }
  | { kind: "move"; before: Drawing; current: Drawing; handle: number | null; from: DrawingPoint };

export type ChartDrawings = {
  tool: DrawingTool | null;
  pickTool: (tool: DrawingTool | null) => void;
  magnet: boolean;
  setMagnet: (on: boolean) => void;
  drawings: Drawing[];
  selected: Drawing | null;
  select: (id: string | null) => void;
  /** The Drawing just placed, until another is selected: a text's words are then typed at once. */
  fresh: string | null;
  /** Replaces a Drawing with a changed copy (restyled, locked, hidden), as one undoable edit. */
  change: (before: Drawing, after: Drawing) => void;
  /** Deletes a Drawing, or first asks what becomes of its Price Alerts when it has any. */
  remove: (drawing: Drawing) => void;
  /** A delete waiting on what becomes of the Drawing's alerts. */
  deleting: { drawing: Drawing; alerts: PriceAlert[] } | null;
  /** Answers it: the alerts go with the Drawing, are kept on the price, or nothing is deleted. */
  confirmDelete: (choice: "delete" | "keep" | "cancel") => void;
  /** The Drawings with an active alert, which the chart marks. */
  setAlerted: (ids: ReadonlySet<string>) => void;
  /** Handles a key pressed on the chart; true when it was the Drawings'. */
  onKey: (e: React.KeyboardEvent) => boolean;
  /** Called when the chart is made; returns what to call when it goes. */
  mount: (chart: IChartApi) => () => void;
  /** Called with the chart's price series and drawn bars whenever either changes. */
  show: (series: ISeriesApi<SeriesType>, bars: readonly Candle[]) => void;
};

/** The symbol's alerts on a Drawing, as the chart has them. */
type AlertsOnDrawing = (drawingId: string) => PriceAlert[];

const NO_ALERTS: AlertsOnDrawing = () => [];
const NONE: ReadonlySet<string> = new Set();

export function useChartDrawings(
  symbol: string,
  containerRef: RefObject<HTMLDivElement | null>,
  alertsOnDrawing: AlertsOnDrawing = NO_ALERTS,
  /** False where the symbol has no Drawings (a Spread, #210): none is read from the server. */
  on = true
): ChartDrawings {
  const drawings = useDrawings(symbol);
  const store = useDrawingsStore;
  const [tool, setTool] = useState<DrawingTool | null>(null);
  const [magnet, setMagnet] = useState(false);
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [fresh, setFresh] = useState<string | null>(null);
  const [deleting, setDeleting] = useState<ChartDrawings["deleting"]>(null);
  const [alerted, setAlerted] = useState<ReadonlySet<string>>(NONE);
  const alertsRef = useRef(alertsOnDrawing);
  alertsRef.current = alertsOnDrawing;
  /** What an undo or redo that takes a Drawing away records of its alerts. */
  const alertInputsOn = useCallback<AlertsOn>((id) => alertsRef.current(id).map(inputOf), []);

  const alertedRef = useRef(alerted);
  alertedRef.current = alerted;
  const layerRef = useRef<DrawingsLayer | null>(null);
  const barsRef = useRef<readonly Candle[]>([]);
  const draftRef = useRef<Draft | null>(null);
  const lastPointerRef = useRef<ScreenPoint | null>(null);
  const live = useRef({ symbol, drawings, tool, magnet, selectedId, deleting: deleting !== null });
  live.current = { symbol, drawings, tool, magnet, selectedId, deleting: deleting !== null };

  const selected = useMemo(() => drawings.find((d) => d.id === selectedId) ?? null, [drawings, selectedId]);

  // ---- the symbol's Drawings, from the server ----
  useEffect(() => {
    if (!on) return;
    const refresh = () => {
      void store.getState().load(symbol).catch(() => {});
      void store.getState().flush();
    };
    refresh();
    const onVisible = () => {
      if (document.visibilityState === "visible") refresh();
    };
    window.addEventListener("focus", refresh);
    document.addEventListener("visibilitychange", onVisible);
    const timer = setInterval(refresh, REFRESH_MS);
    return () => {
      window.removeEventListener("focus", refresh);
      document.removeEventListener("visibilitychange", onVisible);
      clearInterval(timer);
    };
  }, [symbol, store, on]);

  // Another symbol: nothing of the last one stays selected or half placed.
  useEffect(() => {
    draftRef.current = null;
    setSelectedId(null);
    setDeleting(null);
  }, [symbol]);

  // ---- the scene the layer draws ----
  const pushScene = useCallback(() => {
    const draft = draftRef.current;
    let shown: readonly Drawing[] = live.current.drawings;
    if (draft?.kind === "place") shown = [...shown, draft.drawing];
    else if (draft?.kind === "move") shown = shown.map((d) => (d.id === draft.current.id ? draft.current : d));
    const selectedNow = draft?.kind === "move" ? draft.current.id : live.current.selectedId;
    layerRef.current?.setScene({ drawings: shown, selected: selectedNow, alerted: alertedRef.current });
  }, []);
  useEffect(pushScene, [drawings, selectedId, alerted, pushScene]);

  const mount = useCallback(
    (chart: IChartApi) => {
      const layer = new DrawingsLayer(chart);
      layerRef.current = layer;
      pushScene();
      return () => {
        if (layerRef.current === layer) layerRef.current = null;
      };
    },
    [pushScene]
  );
  const show = useCallback(
    (series: ISeriesApi<SeriesType>, bars: readonly Candle[]) => {
      barsRef.current = bars;
      const layer = layerRef.current;
      if (!layer) return;
      layer.attachTo(series);
      layer.setTimes(bars.map((c) => c.time));
      pushScene();
    },
    [pushScene]
  );

  // ---- edits ----
  const edit = useCallback(
    (before: Drawing | null, after: Drawing | null) => store.getState().edit(live.current.symbol, { before, after }),
    [store]
  );
  const place = useCallback(
    (drawing: Drawing) => {
      edit(null, drawing);
      setSelectedId(drawing.id);
      setFresh(drawing.id);
      setTool(null);
    },
    [edit]
  );
  const select = useCallback((id: string | null) => {
    setSelectedId(id);
    setFresh(null);
  }, []);
  const change = useCallback((before: Drawing, after: Drawing) => edit(before, after), [edit]);
  const removeNow = useCallback(
    (drawing: Drawing, alerts: Pick<DrawingEdit, "alerts" | "keepAlerts"> = {}) => {
      store.getState().edit(live.current.symbol, { before: drawing, after: null, ...alerts });
      setSelectedId((id) => (id === drawing.id ? null : id));
    },
    [store]
  );
  const remove = useCallback(
    (drawing: Drawing) => {
      const alerts = alertsRef.current(drawing.id);
      if (alerts.length === 0) removeNow(drawing);
      else setDeleting({ drawing, alerts });
    },
    [removeNow]
  );
  const confirmDelete = useCallback(
    (choice: "delete" | "keep" | "cancel") => {
      const asked = deleting;
      setDeleting(null);
      if (!asked || choice === "cancel") return;
      // The Drawing as it is now, should it have changed while this was asked.
      const drawing = live.current.drawings.find((d) => d.id === asked.drawing.id);
      if (!drawing) return;
      if (choice === "keep") removeNow(drawing, { keepAlerts: true });
      else removeNow(drawing, { alerts: alertsRef.current(drawing.id).map(inputOf) });
    },
    [deleting, removeNow]
  );

  // ---- the pointer ----
  /** The chart's point under the screen point, moved by the magnet when it is on. */
  const pointAt = useCallback((at: ScreenPoint): DrawingPoint | null => {
    const layer = layerRef.current;
    const point = layer?.projection()?.fromScreen(at) ?? null;
    if (!point || !layer || !live.current.magnet) return point;
    return magnetSnap(point, barsRef.current, layer.timeIndex);
  }, []);

  useEffect(() => {
    const el = containerRef.current;
    if (!el) return;
    let owned = false;
    const local = (e: { clientX: number; clientY: number }): ScreenPoint => {
      const r = el.getBoundingClientRect();
      return { x: e.clientX - r.left, y: e.clientY - r.top };
    };
    const inPane = (p: ScreenPoint) => {
      const size = layerRef.current?.paneSize();
      return !!size && p.x >= 0 && p.y >= 0 && p.x <= size.width && p.y <= size.height;
    };
    const focusChart = () => (el.closest(".chart-widget") as HTMLElement | null)?.focus({ preventScroll: true });

    // While a press is the Drawings', the chart never hears of it.
    const swallow = (e: Event) => {
      if (owned) e.stopPropagation();
    };
    const swallowed = ["mousedown", "mousemove", "mouseup", "touchstart", "touchmove", "touchend"] as const;

    const follow = (at: ScreenPoint) => {
      const draft = draftRef.current;
      if (!draft) return;
      const to = pointAt(at);
      if (!to) return;
      if (draft.kind === "place") {
        draft.drawing = following(draft.drawing, draft.fixed, to);
        if (Math.hypot(at.x - draft.downAt.x, at.y - draft.downAt.y) > DRAG_PX) draft.dragging = true;
      } else {
        const index = layerRef.current?.timeIndex;
        if (!index) return;
        draft.current =
          draft.handle === null
            ? // A whole Drawing moves by the pointer's travel, never snapped.
              moveDrawing(draft.before, draft.from, layerRef.current?.projection()?.fromScreen(at) ?? draft.from, index)
            : moveHandle(draft.before, draft.handle, to, index);
      }
      pushScene();
    };

    /** The following point is placed where it is: the Drawing is placed with its last, or
     * the next one follows the pointer. */
    const fixPoint = (draft: Extract<Draft, { kind: "place" }>) => {
      const fixed = draft.fixed + 1;
      if (fixed >= TOOLS[draft.drawing.tool].points) {
        draftRef.current = null;
        place(draft.drawing);
        return;
      }
      draftRef.current = { ...draft, fixed, dragging: false };
      pushScene();
    };
    const onWindowMove = (e: PointerEvent) => follow(local(e));
    const release = () => {
      owned = false;
      window.removeEventListener("pointermove", onWindowMove);
      window.removeEventListener("pointerup", onWindowUp);
      window.removeEventListener("pointercancel", onWindowUp);
    };
    const onWindowUp = (e: PointerEvent) => {
      const draft = draftRef.current;
      release();
      if (!draft) return;
      if (draft.kind === "place") {
        // A click or tap waits for the next point; a drag places one at its release.
        if (!draft.dragging) return;
        follow(local(e));
        fixPoint(draft);
        return;
      }
      draftRef.current = null;
      if (JSON.stringify(draft.current) !== JSON.stringify(draft.before)) edit(draft.before, draft.current);
      pushScene();
    };
    const own = (e: PointerEvent) => {
      owned = true;
      // No compatibility mouse events follow, so the chart neither pans nor takes the focus.
      e.preventDefault();
      focusChart();
      window.addEventListener("pointermove", onWindowMove);
      window.addEventListener("pointerup", onWindowUp);
      window.addEventListener("pointercancel", onWindowUp);
    };

    const onDown = (e: PointerEvent) => {
      if (e.pointerType === "mouse" && e.button !== 0) return;
      // Nothing to place or grab: the press is the chart's.
      if (!live.current.tool && !draftRef.current && live.current.drawings.length === 0) return;
      const at = local(e);
      if (!inPane(at)) return;
      lastPointerRef.current = at;
      const { tool: active, symbol: sym, drawings: all } = live.current;
      const draft = draftRef.current;

      if (draft?.kind === "place") {
        // The next click or tap of a tool of two or three points.
        // The press stays the Drawings' until it is let go, so the chart doesn't pan on it.
        own(e);
        const to = pointAt(at);
        if (!to) return;
        fixPoint({ ...draft, drawing: following(draft.drawing, draft.fixed, to), downAt: at, dragging: false });
        return;
      }
      if (active) {
        const point = pointAt(at);
        if (!point) return;
        own(e);
        if (TOOLS[active].points === 1) {
          place(newDrawing(sym, active, [point]));
          return;
        }
        const points = Array.from({ length: TOOLS[active].points }, () => point);
        draftRef.current = { kind: "place", drawing: newDrawing(sym, active, points), fixed: 1, downAt: at, dragging: false };
        pushScene();
        return;
      }

      const layer = layerRef.current;
      const hit = layer ? hitTest(all, layer.placed(all), at, e.pointerType === "touch" ? HIT_TOLERANCE.touch : HIT_TOLERANCE.mouse) : null;
      if (!hit) {
        if (live.current.selectedId) select(null);
        return;
      }
      select(hit.id);
      const drawing = all.find((d) => d.id === hit.id);
      const from = layer?.projection()?.fromScreen(at);
      // A locked Drawing is selected, never moved: the press pans the chart.
      if (!drawing || drawing.locked || !from) return;
      own(e);
      draftRef.current = { kind: "move", before: drawing, current: drawing, handle: hit.handle, from };
      pushScene();
    };

    const onHover = (e: PointerEvent) => {
      const at = local(e);
      lastPointerRef.current = layerRef.current && inPane(at) ? at : null;
      if (owned || (!live.current.tool && !draftRef.current && live.current.drawings.length === 0)) return;
      const draft = draftRef.current;
      if (draft?.kind === "place" && lastPointerRef.current) {
        follow(at);
        return;
      }
      if (e.buttons) return;
      const layer = layerRef.current;
      const all = live.current.drawings;
      const hit = layer && lastPointerRef.current ? hitTest(all, layer.placed(all), at, HIT_TOLERANCE.mouse) : null;
      el.style.cursor = live.current.tool ? "crosshair" : hit ? (all.find((d) => d.id === hit.id)?.locked ? "pointer" : "move") : "";
    };
    const onLeave = () => {
      lastPointerRef.current = null;
    };

    const onContextMenu = (e: MouseEvent) => {
      const at = local(e);
      const layer = layerRef.current;
      const all = live.current.drawings;
      const hit = layer && inPane(at) ? hitTest(all, layer.placed(all), at, HIT_TOLERANCE.mouse) : null;
      if (!hit) return;
      // Its menu is the selected Drawing's bar above the chart.
      e.preventDefault();
      select(hit.id);
    };

    el.addEventListener("pointerdown", onDown, true);
    el.addEventListener("pointermove", onHover);
    el.addEventListener("pointerleave", onLeave);
    el.addEventListener("contextmenu", onContextMenu);
    for (const type of swallowed) el.addEventListener(type, swallow, true);
    return () => {
      release();
      el.removeEventListener("pointerdown", onDown, true);
      el.removeEventListener("pointermove", onHover);
      el.removeEventListener("pointerleave", onLeave);
      el.removeEventListener("contextmenu", onContextMenu);
      for (const type of swallowed) el.removeEventListener(type, swallow, true);
    };
  }, [containerRef, pointAt, place, select, edit, pushScene]);

  // ---- the keyboard ----
  const cancelPlacing = useCallback(() => {
    if (draftRef.current?.kind !== "place") return false;
    draftRef.current = null;
    pushScene();
    return true;
  }, [pushScene]);

  const pickTool = useCallback(
    (next: DrawingTool | null) => {
      cancelPlacing();
      setTool(next);
    },
    [cancelPlacing]
  );

  const onKey = useCallback(
    (e: React.KeyboardEvent): boolean => {
      if ((e.target as HTMLElement).closest("input, select, textarea")) return false;
      const mod = e.ctrlKey || e.metaKey;
      const { symbol: sym, selectedId: sel, drawings: all } = live.current;
      const consume = () => {
        e.preventDefault();
        e.stopPropagation();
        return true;
      };
      if (mod && !e.altKey && e.code === "KeyZ") {
        if (e.shiftKey) store.getState().redo(sym, alertInputsOn);
        else store.getState().undo(sym, alertInputsOn);
        return consume();
      }
      if (mod && !e.altKey && !e.shiftKey && e.code === "KeyY") {
        store.getState().redo(sym, alertInputsOn);
        return consume();
      }
      if (e.altKey && !mod && e.code === "KeyT") {
        pickTool("trend");
        return consume();
      }
      if (e.altKey && !mod && e.code === "KeyH") {
        // At the pointer's price when it is over the chart, else at the last bar's close.
        const layer = layerRef.current;
        const bars = barsRef.current;
        const last = bars.at(-1);
        const at = lastPointerRef.current;
        const point = (at && pointAt(at)) ?? (last ? { time: last.time, price: last.close } : null);
        if (layer && point) place(newDrawing(sym, "hline", [point]));
        return consume();
      }
      if ((e.key === "Delete" || e.key === "Backspace") && !mod && !e.altKey && sel) {
        const drawing = all.find((d) => d.id === sel);
        if (drawing) remove(drawing);
        return consume();
      }
      if (e.key === "Escape") {
        // One step back at a time: a delete being asked about, the half-placed Drawing, the tool,
        // then the selection. The Workspace's own Escape (restoring a maximized chart) comes after.
        if (live.current.deleting) {
          setDeleting(null);
          return consume();
        }
        if (cancelPlacing()) return consume();
        if (live.current.tool) {
          setTool(null);
          return consume();
        }
        if (sel) {
          setSelectedId(null);
          return consume();
        }
      }
      return false;
    },
    [store, pickTool, pointAt, place, remove, cancelPlacing, alertInputsOn]
  );

  return {
    tool,
    pickTool,
    magnet,
    setMagnet,
    drawings,
    selected,
    select,
    fresh,
    change,
    remove,
    deleting,
    confirmDelete,
    setAlerted,
    onKey,
    mount,
    show,
  };
}
