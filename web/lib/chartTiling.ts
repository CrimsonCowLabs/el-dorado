/**
 * Tiling presets (#167): 2, 4 or 6 chart widgets laid out at once, side by side and in rows, over
 * the Workspace's visible height. It is the Workspace's own grid, so the tiles are ordinary
 * layout items, saved with the Workspace like any other and moved or resized as usual afterwards.
 * Pure: the store applies what this returns.
 */
import type { LayoutItem, WidgetInstance } from "../store/terminal";

export const TILE_PRESETS = [2, 4, 6] as const;
export type TilePreset = (typeof TILE_PRESETS)[number];

/** Each preset's tiles, across and down. */
export const TILE_GRID: Record<TilePreset, { across: number; down: number }> = {
  2: { across: 2, down: 1 },
  4: { across: 2, down: 2 },
  6: { across: 3, down: 2 },
};

/** The Workspace grid's columns, row height and margin (px), as Workspace draws it. */
export const GRID_COLS = 12;
export const GRID_ROW_HEIGHT = 30;
export const GRID_MARGIN = 4;

/** The fewest grid rows a tile is, so a short window still gets usable charts. */
export const MIN_TILE_ROWS = 8;

/** How many grid rows fit a height in pixels: react-grid-layout draws n rows n·(30+4)+4 tall. */
export function gridRowsFor(heightPx: number): number {
  return Math.floor((heightPx - GRID_MARGIN) / (GRID_ROW_HEIGHT + GRID_MARGIN));
}

/** The chart widgets in reading order: by where they are in the grid, top to bottom, left to right. */
function chartsInOrder(widgets: readonly WidgetInstance[], layout: readonly LayoutItem[]): WidgetInstance[] {
  const at = new Map(layout.map((l) => [l.i, l]));
  const place = (w: WidgetInstance) => at.get(w.id) ?? { y: Number.POSITIVE_INFINITY, x: 0 };
  return widgets
    .filter((w) => w.type === "chart")
    .map((w, i) => ({ w, i }))
    .sort((a, b) => place(a.w).y - place(b.w).y || place(a.w).x - place(b.w).x || a.i - b.i)
    .map(({ w }) => w);
}

/**
 * The Workspace with `preset` chart widgets tiled over its top `rows` grid rows: the charts it
 * has, in reading order, and new ones made with `newChart` for any it lacks. Every other widget
 * (a chart beyond the preset's count too) keeps its place and size below the tiles.
 */
export function tileCharts(
  workspace: { widgets: readonly WidgetInstance[]; layout: readonly LayoutItem[] },
  preset: TilePreset,
  rows: number,
  newChart: (n: number) => WidgetInstance
): { widgets: WidgetInstance[]; layout: LayoutItem[] } {
  const { across, down } = TILE_GRID[preset];
  const charts = chartsInOrder(workspace.widgets, workspace.layout).slice(0, preset);
  const made: WidgetInstance[] = [];
  while (charts.length + made.length < preset) made.push(newChart(made.length));
  const tiled = [...charts, ...made];

  const w = GRID_COLS / across;
  const h = Math.max(MIN_TILE_ROWS, Math.floor(rows / down));
  const tiles: LayoutItem[] = tiled.map((chart, k) => ({ i: chart.id, x: (k % across) * w, y: Math.floor(k / across) * h, w, h }));
  const tiledIds = new Set(tiled.map((c) => c.id));
  // The rest move down by the tiles' height, so they keep their order under them.
  const below = workspace.layout.filter((l) => !tiledIds.has(l.i)).map((l) => ({ ...l, y: l.y + down * h }));
  return { widgets: [...workspace.widgets, ...made], layout: [...tiles, ...below] };
}
