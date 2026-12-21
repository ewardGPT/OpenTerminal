/**
 * Exact Bookmap heatmap color pipeline, recovered from Bookmap 8.0.0.13.
 *
 * Sources (decompiled with CFR):
 *   velox/contrast/a.java            palette schemes + dimming
 *   velox/contrast/CustomColorMapping.java  key-point interpolation
 *   velox/contrast/c.java           histogram over visible columns
 *   velox/contrast/e.java           logarithmic size -> index scale
 *   velox/contrast/b.java           percentile clipping + LUT construction
 *   velox/gui/x.java                default parameters (sliders)
 *   velox/config/beans/ColormapSpecificAutoContrastSettings.java  defaults
 *
 * The palette below was validated byte-for-byte against Bookmap's own
 * velox.contrast.a#a(String,double) output for all 256 entries at dimming
 * 0.0, 0.4 and 1.0. The LUT is validated against velox.contrast.b#a(...)
 * oracle output for several histograms.
 */

export type Rgb = readonly [number, number, number];

/**
 * Base colour at x=0 for the default dark theme (Bookmap2 scheme).
 * Observed from velox.contrast.a: FF161E21 at dimming 0.
 */
export const BOOKMAP_BASE_RGB: Rgb = [22, 30, 33];

export type ColorKeyPoint = { x: number; rgb: Rgb };

/** Bookmap2 key points, in sRGB 0..255. */
export const BOOKMAP2_KEY_POINTS: readonly ColorKeyPoint[] = [
  { x: 0.0, rgb: [22, 30, 33] },
  { x: 0.45045045045045046, rgb: [0, 140, 204] },
  { x: 0.6246246246246246, rgb: [237, 237, 237] },
  { x: 0.7687687687687688, rgb: [255, 255, 0] },
  { x: 0.8778778778778779, rgb: [255, 155, 0] },
  { x: 0.958958958958959, rgb: [255, 0, 0] },
  { x: 1.0000200000000001, rgb: [150, 0, 0] },
];

function channelAt(keyPoints: readonly ColorKeyPoint[], x: number, channel: 0 | 1 | 2): number {
  const first = keyPoints[0];
  const last = keyPoints[keyPoints.length - 1];
  if (x <= first.x) return first.rgb[channel] / 255;
  if (x >= last.x) return last.rgb[channel] / 255;
  for (let i = 1; i < keyPoints.length; i++) {
    const a = keyPoints[i - 1];
    const b = keyPoints[i];
    if (x <= b.x) {
      if (x <= a.x) return a.rgb[channel] / 255;
      const t = (x - a.x) / (b.x - a.x);
      return (a.rgb[channel] + (b.rgb[channel] - a.rgb[channel]) * t) / 255;
    }
  }
  return last.rgb[channel] / 255;
}

/**
 * One palette channel exactly as Bookmap computes it:
 * (int)(mapping(x) * 255) clamped, then optional dimming toward the base
 * colour with Math.round.
 */
function paletteChannel(
  keyPoints: readonly ColorKeyPoint[],
  x: number,
  channel: 0 | 1 | 2,
  dimming: number,
  base: Rgb
): number {
  const raw = Math.trunc(channelAt(keyPoints, x, channel) * 255);
  let value = Math.max(0, Math.min(255, raw));
  if (dimming > 0) {
    const target = base[channel];
    value = Math.round(Math.max(target, value - (value - target) * dimming));
  }
  return value;
}

/** 256-entry RGB palette for the Bookmap2 scheme. */
export function bookmap2Palette(dimming = 0.4): Uint8Array {
  const base = BOOKMAP_BASE_RGB;
  const out = new Uint8Array(256 * 3);
  for (let i = 0; i < 256; i++) {
    const x = i / 255;
    for (let c = 0; c < 3; c++) {
      out[i * 3 + c] = paletteChannel(BOOKMAP2_KEY_POINTS, x, c as 0 | 1 | 2, dimming, base);
    }
  }
  return out;
}

/** 256 CSS colours for the Bookmap2 scheme. */
export function bookmap2PaletteCss(dimming = 0.4): string[] {
  const rgb = bookmap2Palette(dimming);
  const out: string[] = new Array(256);
  for (let i = 0; i < 256; i++) out[i] = `rgb(${rgb[i * 3]},${rgb[i * 3 + 1]},${rgb[i * 3 + 2]})`;
  return out;
}

function trailingZeros(value: number): number {
  let count = 0;
  while (value > 1 && value % 2 === 0) {
    value /= 2;
    count++;
  }
  return count;
}

/**
 * Bookmap's size -> index scale (velox.contrast.e): linear below
 * linearThreshold, then stepsPerDoubling buckets per doubling.
 */
export class ContrastScale {
  readonly linearThreshold: number;
  readonly stepsPerDoubling: number;
  readonly indexSpaceSize: number;
  private readonly d: number;
  private readonly c: number;

  constructor(maxSize: number, linearThreshold = 4096, stepsPerDoubling = 256) {
    this.linearThreshold = linearThreshold;
    this.stepsPerDoubling = stepsPerDoubling;
    this.d = trailingZeros(linearThreshold);
    this.c = trailingZeros(stepsPerDoubling);
    this.indexSpaceSize = this.index(Math.max(0, maxSize)) + 1;
  }

  index(size: number): number {
    if (size < this.linearThreshold) return Math.max(0, Math.trunc(size));
    const n = Math.floor(Math.log2(size));
    const rest = size - 2 ** n;
    const doublings = n - this.d;
    const within = Math.floor(rest / 2 ** (n - this.c));
    return this.linearThreshold + doublings * 2 ** this.c + within;
  }

  size(index: number): number {
    if (index < this.linearThreshold) return index;
    const offset = index - this.linearThreshold;
    const doublings = Math.floor(offset / 2 ** this.c);
    const within = offset % 2 ** this.c;
    const exponent = this.d + doublings;
    if (exponent >= 63) return Number.MAX_SAFE_INTEGER;
    return 2 ** exponent + within * 2 ** (exponent - this.c);
  }
}

/**
 * Histogram of run lengths per log-index over visible columns
 * (velox.contrast.c#a(IntObjectMap,e,boolean,int,e)). Missing levels count as
 * size 0, matching Bookmap's zero-filled price rows.
 */
export function buildHistogram(
  columns: readonly ReadonlyMap<number, number>[],
  prices: readonly number[],
  scale: ContrastScale
): Int32Array {
  const rows = prices.length;
  const hist = new Int32Array(scale.indexSpaceSize);
  const previous = new Int32Array(rows).fill(-1);
  const run = new Int32Array(rows);
  for (const column of columns) {
    for (let row = 0; row < rows; row++) {
      const index = scale.index(column.get(prices[row]) ?? 0);
      if (index === previous[row]) {
        run[row]++;
        continue;
      }
      if (previous[row] !== -1) hist[previous[row]] += run[row];
      previous[row] = index;
      run[row] = 1;
    }
  }
  for (let row = 0; row < rows; row++) {
    if (previous[row] !== -1) hist[previous[row]] += run[row];
  }
  return hist;
}

/**
 * Percentile clipping of the histogram (velox.contrast.b#a(qN.c,double,
 * boolean,double,boolean)) with the default cut-offs 15% black / 4% white.
 */
export function clipHistogram(hist: Int32Array, blackFraction = 0.15, whiteFraction = 0.04): Int32Array {
  const length = hist.length;
  let total = 0;
  for (const value of hist) total += value;
  if (total === 0) return new Int32Array(0);
  const useWalk = length > 5;
  let low = 0;
  let high = length - 1;
  // These remainders are mutated by the walk and then subtracted from the
  // edge buckets, exactly as in velox.contrast.b#a(...).
  let blackRemaining = Math.trunc(total * blackFraction);
  let whiteRemaining = Math.trunc(total * whiteFraction);
  if (useWalk) {
    while (blackRemaining >= 0 && low < length) {
      blackRemaining -= hist[low];
      if (blackRemaining < 0) break;
      low++;
    }
    while (whiteRemaining >= 0 && high >= 0) {
      whiteRemaining -= hist[high];
      if (whiteRemaining < 0) break;
      high--;
    }
  }
  if (high <= low) high = low + 1;
  const out = new Int32Array(high + 1);
  const count = Math.min(high, length - 1) - low + 1;
  if (low >= 0 && count > 0) {
    for (let i = 0; i < count; i++) out[low + i] = hist[low + i];
  }
  if (low < high) {
    out[low] -= blackRemaining;
    out[high] -= whiteRemaining;
  } else {
    const black = hist[low] + blackRemaining;
    const white = hist[low] + whiteRemaining;
    out[low] = hist[low] - black - white;
  }
  return out;
}


export type LutOptions = {
  /** Weight of the histogram equalization term (slider, default 50%). */
  equalization?: number;
  /** Colour-map split / maximum byte fraction (slider, default 90%). */
  colorMapSplit?: number;
  /** x/z curve split (default 60%). */
  xlut?: number;
  /** x/z curve strength (default 70%). */
  zlut?: number;
};

/**
 * Byte LUT from a clipped histogram (velox.contrast.b#a(qN.c,e,double,
 * DoubleToDoubleFunction,double,boolean,double,boolean,double,int)).
 * `n` is the histogram length before clipping, as passed by the caller.
 */
export function buildLut(
  hist: Int32Array,
  scale: ContrastScale,
  n: number,
  options: LutOptions = {}
): Uint8Array {
  const equalization = options.equalization ?? 0.5;
  const colorMapSplit = options.colorMapSplit ?? 0.9;
  const xlut = options.xlut ?? 0.6;
  const zlut = options.zlut ?? 0.7;
  const length = hist.length;
  if (length === 0) return Uint8Array.of(0);

  const firstNonZero = (() => {
    for (let i = 0; i < length; i++) if (hist[i] !== 0) return i;
    return 0;
  })();
  const lowIndex = firstNonZero;
  const highIndex = length - 1;
  const lowSize = scale.size(lowIndex);
  const highSize = scale.size(highIndex);
  const sizeSpan = highSize - lowSize;
  // Tail mapping for indices beyond the clipped histogram uses its own span
  // (d11 = e2.a(max(n-1, len-1)) - e2.a(len-1)), not the by-size span.
  const lastHistSize = scale.size(length - 1);
  const maxIndexSize = scale.size(Math.max(n - 1, length - 1));
  const tailSpan = maxIndexSize - lastHistSize;

  let total = 0;
  for (const value of hist) total += value;
  const cumulative = new Float64Array(length + 1);
  let running = 0;
  for (let i = 0; i < length; i++) {
    cumulative[i] = total > 0 ? running / total : 0;
    running += hist[i];
  }
  cumulative[length] = 1;

  // b2 has length+1 with b2[length] = 1, so the Java expression
  // b2[b2.a()-1] + b2[b2.a()-2] is cumulative[length] + cumulative[length-1].
  const topTwo = length >= 2 ? cumulative[length] + cumulative[length - 1] : 1;
  const lowPair = cumulative[lowIndex] + cumulative[Math.min(lowIndex + 1, length)];

  const lut = new Uint8Array(n);
  for (let i = 0; i < n; i++) {
    let value: number;
    if (i < length) {
      const bySize =
        i < lowIndex
          ? 0
          : i === highIndex && i === lowIndex
            ? 0.5
            : sizeSpan <= 0
              ? 0.5
              : Math.min(1, (scale.size(i) - lowSize) / sizeSpan);
      const byRank =
        i < lowIndex
          ? 0
          : topTwo === lowPair
            ? 0.5
            : (cumulative[i] + cumulative[Math.min(i + 1, length)] - lowPair) / (topTwo - lowPair);
      let mixed = byRank * equalization + bySize * (1 - equalization);
      mixed = intersectCurve(mixed, xlut, zlut);
      value = Math.trunc(mixed * colorMapSplit * 255);
    } else {
      const ratio = tailSpan > 0 ? (scale.size(i) - lastHistSize) / tailSpan : 1;
      value = Math.trunc((colorMapSplit + (1 - colorMapSplit) * ratio) * 255);
    }
    lut[i] = value & 0xff;
  }
  return lut;
}

function intersectCurve(value: number, split: number, strength: number): number {
  if (value < 0) return 0;
  if (value > 1) return 1;
  if (value < split) return strength * value;
  if (value > split) {
    return ((value - split) * (1 - strength * split)) / (1 - split) + strength * split;
  }
  return strength * split;
}

