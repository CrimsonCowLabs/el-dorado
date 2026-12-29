/**
 * The areas a fill between two of an Indicator's outputs shades (#163), such as Ichimoku's cloud
 * between its leading spans: pure geometry, so the chart's FillLayer only paints what this works
 * out. Each area runs along the `from` line and back along the `to` line, and is split where the
 * two cross, so each side takes its own colour.
 */

/** One bar's x and both lines' values and y there; null where either has no value. */
export type FillPoint = { x: number; from: number; to: number; yFrom: number; yTo: number };

export type FillArea = {
  /** Whether `from` is at or above `to` here: the fill's colour, else its negativeColor. */
  above: boolean;
  /** The outline, along `from` then back along `to`. */
  points: Array<{ x: number; y: number }>;
};

export function fillAreas(points: ReadonlyArray<FillPoint | null>): FillArea[] {
  const areas: FillArea[] = [];
  let top: Array<{ x: number; y: number }> = [];
  let bottom: Array<{ x: number; y: number }> = [];
  let above = true;
  const close = () => {
    if (top.length >= 2) areas.push({ above, points: [...top, ...bottom.reverse()] });
    top = [];
    bottom = [];
  };
  let prev: FillPoint | null = null;
  for (const pt of points) {
    if (!pt) {
      close();
      prev = null;
      continue;
    }
    const nowAbove = pt.from >= pt.to;
    if (prev && nowAbove !== above) {
      // Where the two cross, by the values' difference along the segment.
      const d0 = prev.from - prev.to;
      const d1 = pt.from - pt.to;
      const t = d0 / (d0 - d1);
      const cross = { x: prev.x + t * (pt.x - prev.x), y: prev.yFrom + t * (pt.yFrom - prev.yFrom) };
      top.push(cross);
      bottom.push(cross);
      close();
      top.push(cross);
      bottom.push(cross);
    }
    above = nowAbove;
    top.push({ x: pt.x, y: pt.yFrom });
    bottom.push({ x: pt.x, y: pt.yTo });
    prev = pt;
  }
  close();
  return areas;
}
