// The chart types lightweight-charts has no series for (#169): high-low bars, columns and volume candles (#212), as custom
// series (its v5 plugin API), so they scale, scroll, take the crosshair and carry primitives (the
// Drawings, Chart Overlays, volume profile) like its own series do. chartTypes.ts works out their data.
import { HIGH_LOW, UP, volumeCandleWidths } from "../../lib/chartTypes";
import {
  customSeriesDefaultOptions,
  type CustomData,
  type CustomSeriesOptions,
  type CustomSeriesWhitespaceData,
  type ICustomSeriesPaneRenderer,
  type ICustomSeriesPaneView,
  type PaneRendererCustomData,
  type PriceToCoordinateConverter,
  type Time,
} from "lightweight-charts";

/** A high-low bar or a column: high and low for the one, the close for both. */
export type BarShapeData = CustomData<Time> & { high?: number; low?: number; close: number };

type BarShapeOptions = CustomSeriesOptions;
type Target = Parameters<ICustomSeriesPaneRenderer["draw"]>[0];

/** How much of a bar's spacing its shape takes; it is never narrower than a device pixel. */
const BODY_SHARE = 0.7;

abstract class BarShapeView implements ICustomSeriesPaneView<Time, BarShapeData, BarShapeOptions>, ICustomSeriesPaneRenderer {
  protected data: PaneRendererCustomData<Time, BarShapeData> | null = null;
  protected options: BarShapeOptions | null = null;

  renderer(): ICustomSeriesPaneRenderer {
    return this;
  }

  update(data: PaneRendererCustomData<Time, BarShapeData>, options: BarShapeOptions): void {
    this.data = data;
    this.options = options;
  }

  isWhitespace(data: BarShapeData | CustomSeriesWhitespaceData<Time>): data is CustomSeriesWhitespaceData<Time> {
    return typeof (data as BarShapeData).close !== "number";
  }

  defaultOptions(): BarShapeOptions {
    return { ...customSeriesDefaultOptions, color: HIGH_LOW };
  }

  abstract priceValueBuilder(row: BarShapeData): number[];

  draw(target: Target, toY: PriceToCoordinateConverter): void {
    const data = this.data;
    const range = data?.visibleRange;
    if (!data || !range || !this.options) return;
    const fallback = this.options.color;
    target.useBitmapCoordinateSpace(({ context: ctx, bitmapSize, horizontalPixelRatio: hpr, verticalPixelRatio: vpr }) => {
      const width = Math.max(1, Math.floor(data.barSpacing * BODY_SHARE * hpr));
      for (let i = range.from; i < range.to; i++) {
        const bar = data.bars[i];
        if (!bar) continue;
        const span = this.span(bar.originalData, toY, bitmapSize.height / vpr);
        if (!span) continue;
        const top = Math.round(Math.min(span.top, span.bottom) * vpr);
        const height = Math.max(1, Math.round(Math.abs(span.bottom - span.top) * vpr));
        ctx.fillStyle = bar.barColor || fallback;
        ctx.fillRect(Math.round(bar.x * hpr - width / 2), top, width, height);
      }
    });
  }

  /** Where a bar's shape runs, in media pixels from the top of the pane. */
  protected abstract span(row: BarShapeData, toY: PriceToCoordinateConverter, paneHeight: number): { top: number; bottom: number } | null;
}

/** High-low: a bar from each Price Bar's low to its high. Its last value, for the price scale's label, is the close. */
export class HighLowSeries extends BarShapeView {
  priceValueBuilder(row: BarShapeData): number[] {
    return [row.low ?? row.close, row.high ?? row.close, row.close];
  }

  protected span(row: BarShapeData, toY: PriceToCoordinateConverter) {
    const top = row.high === undefined ? null : toY(row.high);
    const bottom = row.low === undefined ? null : toY(row.low);
    return top === null || bottom === null ? null : { top, bottom };
  }
}

/** Columns: a column from the foot of the pane up to each close, so the scale fits the closes alone, not zero. */
export class ColumnsSeries extends BarShapeView {
  priceValueBuilder(row: BarShapeData): number[] {
    return [row.close];
  }

  protected span(row: BarShapeData, toY: PriceToCoordinateConverter, paneHeight: number) {
    const top = toY(row.close);
    return top === null ? null : { top, bottom: paneHeight };
  }
}

/** A volume candle: a Price Bar's OHLC and its volume, with its colours (chartTypes.ts): `color`, the body's, comes as the bar's colour. */
export type VolumeCandleData = CustomData<Time> & {
  open: number;
  high: number;
  low: number;
  close: number;
  volume?: number;
  wickColor?: string;
};

/**
 * Volume candles (#212): candles whose width follows each bar's volume against the bars in view,
 * worked out again at every draw, so as the view scrolls or zooms (volumeCandleWidths()). Each stays
 * centred on its bar's place, as lightweight-charts spaces bars evenly. Its last value, for the
 * price scale's label, is the close.
 */
export class VolumeCandlesSeries implements ICustomSeriesPaneView<Time, VolumeCandleData, CustomSeriesOptions>, ICustomSeriesPaneRenderer {
  private data: PaneRendererCustomData<Time, VolumeCandleData> | null = null;
  private options: CustomSeriesOptions | null = null;

  renderer(): ICustomSeriesPaneRenderer {
    return this;
  }

  update(data: PaneRendererCustomData<Time, VolumeCandleData>, options: CustomSeriesOptions): void {
    this.data = data;
    this.options = options;
  }

  isWhitespace(data: VolumeCandleData | CustomSeriesWhitespaceData<Time>): data is CustomSeriesWhitespaceData<Time> {
    return typeof (data as VolumeCandleData).close !== "number";
  }

  defaultOptions(): CustomSeriesOptions {
    return { ...customSeriesDefaultOptions, color: UP };
  }

  priceValueBuilder(row: VolumeCandleData): number[] {
    return [row.low, row.high, row.close];
  }

  draw(target: Target, toY: PriceToCoordinateConverter): void {
    const data = this.data;
    const range = data?.visibleRange;
    if (!data || !range || !this.options) return;
    const fallback = this.options.color;
    const shown = data.bars.slice(range.from, range.to);
    const widths = volumeCandleWidths(
      shown.map((b) => b.originalData.volume),
      data.barSpacing * (data.conflationFactor || 1)
    );
    target.useBitmapCoordinateSpace(({ context: ctx, horizontalPixelRatio: hpr, verticalPixelRatio: vpr }) => {
      const wick = Math.max(1, Math.floor(hpr));
      shown.forEach((bar, k) => {
        const row = bar.originalData;
        const [high, low, open, close] = [toY(row.high), toY(row.low), toY(row.open), toY(row.close)];
        if (high === null || low === null || open === null || close === null) return;
        const x = Math.round(bar.x * hpr);
        const ink = bar.barColor || fallback;
        ctx.fillStyle = row.wickColor || ink;
        const wickTop = Math.round(high * vpr);
        ctx.fillRect(x - Math.floor(wick / 2), wickTop, wick, Math.max(1, Math.round(low * vpr) - wickTop));
        // Floored, so rounding never takes a candle past its share of the spacing.
        const width = Math.max(1, Math.floor(widths[k] * hpr));
        const top = Math.round(Math.min(open, close) * vpr);
        const height = Math.max(1, Math.round(Math.max(open, close) * vpr) - top);
        const left = x - Math.floor(width / 2);
        ctx.fillStyle = ink;
        ctx.fillRect(left, top, width, height);
      });
    });
  }
}
