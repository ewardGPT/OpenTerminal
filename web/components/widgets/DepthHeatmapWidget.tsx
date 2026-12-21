"use client";

/**
 * Bookmap-style order-book depth heatmap.
 *
 * X is time, Y is an absolute price axis, cell intensity is resting size.
 * Trades are drawn as markers on top of the liquidity raster.
 *
 * The raster is Canvas 2D (axes are SVG): the time x price surface is a
 * per-pixel image that changes every frame, which is what SVG is worst at.
 *
 * Live input is an optional async iterable of JSONL lines, one DepthEvent per
 * line. Without it the widget subscribes to /api/depth/stream and falls back to
 * a deterministic demo book when that endpoint is unavailable or idle, so it
 * always renders. The same contract is what the Bookmap exporter writes:
 *
 *   {"type":"snapshot","symbol":"ES","ts":1700000000000,"bids":[[5000,12]],"asks":[[5000.25,10]]}
 *   {"type":"update","symbol":"ES","ts":1700000000001,"side":"bid","price":5000,"size":12}
 *   {"type":"trade","symbol":"ES","ts":1700000000002,"price":5000.25,"size":3,"aggressor":"buy"}
 */

import { useCallback, useEffect, useRef, useState } from "react";
import * as d3 from "d3";
import {
  bookmap2PaletteCss,
  buildHistogram,
  buildLut,
  clipHistogram,
  ContrastScale,
} from "../../lib/bookmapColor";
import { sseToAsyncIterable } from "../../lib/depthStream";

// ---------------------------------------------------------------------------
// DepthEvent contract (shared with the Bookmap JSONL exporter)
// ---------------------------------------------------------------------------

export type DepthSide = "bid" | "ask";
export type TradeAggressor = "buy" | "sell" | "unknown";

/** A resting level as [price, size]. */
export type DepthLevel = [price: number, size: number];

export type DepthSnapshotEvent = {
  type: "snapshot";
  symbol: string;
  /** Epoch milliseconds. */
  ts: number;
  bids: DepthLevel[];
  asks: DepthLevel[];
};

export type DepthUpdateEvent = {
  type: "update";
  symbol: string;
  /** Epoch milliseconds. */
  ts: number;
  side: DepthSide;
  price: number;
  /** 0 deletes the level. */
  size: number;
};

export type DepthTradeEvent = {
  type: "trade";
  symbol: string;
  /** Epoch milliseconds. */
  ts: number;
  price: number;
  size: number;
  aggressor: TradeAggressor;
};

export type DepthEvent = DepthSnapshotEvent | DepthUpdateEvent | DepthTradeEvent;

const isFiniteNumber = (value: unknown): value is number =>
  typeof value === "number" && Number.isFinite(value);

const isDepthLevels = (value: unknown): value is DepthLevel[] =>
  Array.isArray(value) &&
  value.every(
    (level) =>
      Array.isArray(level) && level.length >= 2 && isFiniteNumber(level[0]) && isFiniteNumber(level[1])
  );

/** Validate one decoded JSON value against the DepthEvent contract. */
export function isDepthEvent(value: unknown): value is DepthEvent {
  if (value === null || typeof value !== "object") return false;
  const event = value as Record<string, unknown>;
  if (typeof event.symbol !== "string" || !isFiniteNumber(event.ts)) return false;
  switch (event.type) {
    case "snapshot":
      return isDepthLevels(event.bids) && isDepthLevels(event.asks);
    case "update":
      return (
        (event.side === "bid" || event.side === "ask") &&
        isFiniteNumber(event.price) &&
        isFiniteNumber(event.size)
      );
    case "trade":
      return (
        isFiniteNumber(event.price) &&
        isFiniteNumber(event.size) &&
        (event.aggressor === "buy" || event.aggressor === "sell" || event.aggressor === "unknown")
      );
    default:
      return false;
  }
}

/** Parse one JSONL line; returns null for blank, malformed or off-contract lines. */
export function parseDepthEvent(line: string): DepthEvent | null {
  const trimmed = line.trim();
  if (!trimmed) return null;
  try {
    const value: unknown = JSON.parse(trimmed);
    return isDepthEvent(value) ? value : null;
  } catch {
    return null;
  }
}

// ---------------------------------------------------------------------------
// Demo book
// ---------------------------------------------------------------------------

function mulberry32(seed: number): () => number {
  let state = seed >>> 0;
  return () => {
    state = (state + 0x6d2b79f5) >>> 0;
    let t = state;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

export type DemoDepthOptions = {
  symbol?: string;
  steps?: number;
  startTs?: number;
  stepMs?: number;
  seed?: number;
};

/**
 * Deterministic ES-style book: a drifting mid, a 36-level ladder, random size
 * churn (including deletions) and aggressor-side trades.
 */
export function createDemoDepthEvents(options: DemoDepthOptions = {}): DepthEvent[] {
  const {
    symbol = "ES",
    steps = 520,
    startTs = Date.UTC(2026, 0, 15, 14, 30),
    stepMs = 250,
    seed = 7,
  } = options;
  const rand = mulberry32(seed);
  const tick = 0.25;
  const roundPrice = (price: number) => Math.round(price / tick) * tick;
  const randomSize = () => Math.round(2 + rand() * 48);
  const events: DepthEvent[] = [];
  const bids = new Map<number, number>();
  const asks = new Map<number, number>();
  const levels = 18;
  let mid = 5000;
  let ts = startTs;

  const snapshot = (at: number) => {
    bids.clear();
    asks.clear();
    for (let i = 1; i <= levels; i++) {
      bids.set(roundPrice(mid - i * tick), randomSize());
      asks.set(roundPrice(mid + i * tick), randomSize());
    }
    events.push({ type: "snapshot", symbol, ts: at, bids: [...bids], asks: [...asks] });
  };

  snapshot(ts);
  for (let step = 0; step < steps; step++) {
    ts += stepMs;
    if (rand() < 0.3) mid = roundPrice(mid + (rand() < 0.5 ? -tick : tick));
    // Recenter the ladder periodically so the visible price window follows mid.
    if (step % 30 === 0) snapshot(ts);

    const updates = 2 + Math.floor(rand() * 6);
    for (let u = 0; u < updates; u++) {
      const side: DepthSide = rand() < 0.5 ? "bid" : "ask";
      const book = side === "bid" ? bids : asks;
      const prices = [...book.keys()];
      if (prices.length === 0) continue;
      const price = prices[Math.floor(rand() * prices.length)];
      const size = rand() < 0.16 ? 0 : randomSize();
      if (size > 0) book.set(price, size);
      else book.delete(price);
      events.push({ type: "update", symbol, ts: ts + Math.floor(rand() * stepMs), side, price, size });
    }

    if (rand() < 0.55) {
      const buy = rand() < 0.5;
      events.push({
        type: "trade",
        symbol,
        ts: ts + Math.floor(rand() * stepMs),
        price: roundPrice(mid + (buy ? tick : -tick)),
        size: 1 + Math.floor(rand() * 18),
        aggressor: buy ? "buy" : "sell",
      });
    }
  }
  return events;
}

// ---------------------------------------------------------------------------
// Book history
// ---------------------------------------------------------------------------

/** Width of one raster column; events inside a bucket refine the open column. */
const COLUMN_MS = 250;
const MAX_COLUMNS = 480;
const MAX_TRADES = 800;
/** How long the endpoint may stay silent before the demo book takes over. */
const DEMO_IDLE_MS = 3000;

type DepthColumn = { ts: number; cells: Map<number, number> };
type DepthTradeMark = { ts: number; price: number; size: number; aggressor: TradeAggressor };

/**
 * Incremental book. Columns are appended as time advances and history is
 * never recomputed; only the open (last) column is refined until its bucket
 * closes, then it becomes immutable.
 */
class DepthBook {
  symbol = "";
  columns: DepthColumn[] = [];
  trades: DepthTradeMark[] = [];
  private bids = new Map<number, number>();
  private asks = new Map<number, number>();

  apply(event: DepthEvent): void {
    if (event.symbol) this.symbol = event.symbol;

    if (event.type === "trade") {
      this.trades.push({ ts: event.ts, price: event.price, size: event.size, aggressor: event.aggressor });
      if (this.trades.length > MAX_TRADES) this.trades.splice(0, this.trades.length - MAX_TRADES);
      return;
    }

    if (event.type === "snapshot") {
      this.bids.clear();
      this.asks.clear();
      for (const [price, size] of event.bids) if (size > 0) this.bids.set(price, size);
      for (const [price, size] of event.asks) if (size > 0) this.asks.set(price, size);
    } else {
      const book = event.side === "bid" ? this.bids : this.asks;
      if (event.size > 0) book.set(event.price, event.size);
      else book.delete(event.price);
    }
    this.appendColumn(event.ts);
  }

  reset(): void {
    this.columns = [];
    this.trades = [];
    this.bids.clear();
    this.asks.clear();
  }

  private appendColumn(ts: number): void {
    const bucket = Math.floor(ts / COLUMN_MS) * COLUMN_MS;
    const last = this.columns[this.columns.length - 1];
    if (last && bucket <= last.ts) {
      last.cells = this.bookCells();
      return;
    }
    this.columns.push({ ts: bucket, cells: this.bookCells() });
    if (this.columns.length > MAX_COLUMNS) this.columns.shift();
  }

  private bookCells(): Map<number, number> {
    const cells = new Map<number, number>();
    for (const [price, size] of this.bids) cells.set(price, size);
    for (const [price, size] of this.asks) cells.set(price, (cells.get(price) ?? 0) + size);
    return cells;
  }
}

// ---------------------------------------------------------------------------
// Rendering helpers
// ---------------------------------------------------------------------------

const MARGIN = { top: 6, right: 58, bottom: 18, left: 6 };
// Exact Bookmap2 palette at Bookmap's default 40% dimming.
const BOOKMAP_PALETTE = bookmap2PaletteCss(0.4);
const DEPTH_LEGEND_GRADIENT = `linear-gradient(90deg, ${[0, 64, 128, 192, 255]
  .map((i) => BOOKMAP_PALETTE[i])
  .join(", ")})`;

/** Smallest positive spacing between levels, i.e. the instrument tick. */
function inferTick(prices: number[]): number {
  const sorted = [...new Set(prices)].sort((a, b) => a - b);
  let tick = Infinity;
  for (let i = 1; i < sorted.length; i++) {
    const diff = sorted[i] - sorted[i - 1];
    if (diff > 1e-9 && diff < tick) tick = diff;
  }
  return Number.isFinite(tick) ? tick : 0.01;
}

/** Tick-aligned price values for the axis, at most ~count labels. */
function priceTicks(domain: [number, number], tick: number, count: number): number[] {
  const strideTicks = Math.max(1, Math.ceil((domain[1] - domain[0]) / tick / Math.max(1, count)));
  const stride = tick * strideTicks;
  const ticks: number[] = [];
  for (let price = Math.ceil(domain[0] / stride) * stride; price <= domain[1]; price += stride) {
    ticks.push(Math.round(price * 1e6) / 1e6);
  }
  return ticks;
}

function styleAxis(selection: d3.Selection<SVGGElement, unknown, null, undefined>): void {
  selection.selectAll("text").attr("fill", "#777").attr("font-size", 9).attr("font-family", "ui-monospace, monospace");
  selection.selectAll("line").attr("stroke", "#2a2a2a");
  selection.select(".domain").attr("stroke", "#2a2a2a");
}

// ---------------------------------------------------------------------------
// Widget
// ---------------------------------------------------------------------------

export type DepthHeatmapProps = {
  /**
   * Optional live JSONL feed: one serialized DepthEvent per line. When
   * omitted, the widget connects to /api/depth/stream and falls back to the
   * demo book while that stream is unavailable or idle.
   */
  stream?: AsyncIterable<string>;
};

export default function DepthHeatmapWidget({ stream }: DepthHeatmapProps) {
  const containerRef = useRef<HTMLDivElement>(null);
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const svgRef = useRef<SVGSVGElement>(null);
  const legendMaxRef = useRef<HTMLSpanElement>(null);
  const symbolRef = useRef<HTMLSpanElement>(null);
  const modelRef = useRef<DepthBook | null>(null);
  if (!modelRef.current) modelRef.current = new DepthBook();

  const [version, setVersion] = useState(0);
  const [status, setStatus] = useState<"waiting" | "demo" | "live" | "ended">("waiting");

  // Ingest: live JSONL lines from the endpoint (or an explicit stream), with
  // the demo book as the fallback while the stream is unavailable or idle.
  // Book mutations are batched into at most one React render per frame.
  useEffect(() => {
    const model = new DepthBook();
    modelRef.current = model;
    const controller = new AbortController();
    let cancelled = false;
    let frame = 0;
    let demoRunning = false;
    let liveSeen = false;
    let idleTimer: number | undefined;

    const scheduleRender = () => {
      if (frame !== 0) return;
      frame = requestAnimationFrame(() => {
        frame = 0;
        if (!cancelled) setVersion((v) => v + 1);
      });
    };

    const startDemo = () => {
      if (cancelled || liveSeen) return;
      demoRunning = true;
      model.reset();
      for (const event of createDemoDepthEvents()) model.apply(event);
      setStatus("demo");
      setVersion((v) => v + 1);
    };

    setStatus("waiting");
    setVersion(0);

    const source =
      stream ?? sseToAsyncIterable("/api/depth/stream", { signal: controller.signal });
    // An explicit stream is the caller's: only the built-in endpoint falls back.
    if (!stream) idleTimer = window.setTimeout(startDemo, DEMO_IDLE_MS);

    void (async () => {
      try {
        for await (const line of source) {
          if (cancelled) break;
          const event = parseDepthEvent(line);
          if (!event) continue;
          if (!liveSeen) {
            liveSeen = true;
            clearTimeout(idleTimer);
            if (demoRunning) model.reset();
            demoRunning = false;
            setStatus("live");
          }
          model.apply(event);
          scheduleRender();
        }
      } catch {
        // A broken feed stops the stream; the last rendered columns stay visible.
      } finally {
        if (!cancelled) setStatus(demoRunning ? "demo" : "ended");
      }
    })();

    return () => {
      cancelled = true;
      controller.abort();
      clearTimeout(idleTimer);
      if (frame !== 0) cancelAnimationFrame(frame);
    };
  }, [stream]);

  const render = useCallback(() => {
    const container = containerRef.current;
    const canvas = canvasRef.current;
    const svgEl = svgRef.current;
    const model = modelRef.current;
    if (!container || !canvas || !svgEl || !model) return;

    const width = container.clientWidth;
    const height = container.clientHeight;
    if (width < 2 || height < 2) return;

    const dpr = window.devicePixelRatio || 1;
    canvas.width = Math.round(width * dpr);
    canvas.height = Math.round(height * dpr);
    canvas.style.width = `${width}px`;
    canvas.style.height = `${height}px`;
    const ctx = canvas.getContext("2d");
    if (!ctx) return;
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.clearRect(0, 0, width, height);

    const svg = d3.select(svgEl);
    svg.selectAll("*").remove();
    svg.attr("width", width).attr("height", height);

    const innerW = width - MARGIN.left - MARGIN.right;
    const innerH = height - MARGIN.top - MARGIN.bottom;
    if (innerW <= 0 || innerH <= 0) return;

    if (symbolRef.current) symbolRef.current.textContent = model.symbol || "ES";

    const columns = model.columns;
    // Anchor the window on the latest non-empty book so a fully cleared book
    // does not blank the axis.
    let anchor: DepthColumn | undefined;
    for (let i = columns.length - 1; i >= 0; i--) {
      if (columns[i].cells.size > 0) {
        anchor = columns[i];
        break;
      }
    }
    if (!anchor) return;

    const anchorPrices = [...anchor.cells.keys()];
    const tick = inferTick(anchorPrices);
    const [minPrice, maxPrice] = d3.extent(anchorPrices) as [number, number];
    const padding = Math.max((maxPrice - minPrice) * 0.08, tick * 3);
    const priceDomain: [number, number] = [minPrice - padding, maxPrice + padding];

    const y = d3.scaleLinear().domain(priceDomain).range([innerH, 0]);
    const firstTs = columns[0].ts;
    const lastTs = Math.max(columns[columns.length - 1].ts + COLUMN_MS, firstTs + COLUMN_MS);
    const x = d3.scaleTime().domain([new Date(firstTs), new Date(lastTs)]).range([0, innerW]);

    let maxSize = 1;
    for (const column of columns) {
      for (const size of column.cells.values()) if (size > maxSize) maxSize = size;
    }

    // Exact Bookmap pipeline: logarithmic size scale -> run-length histogram
    // over visible columns -> percentile clipping -> equalized byte LUT.
    const firstRow = Math.ceil(priceDomain[0] / tick);
    const lastRow = Math.floor(priceDomain[1] / tick);
    const rows: number[] = [];
    for (let row = firstRow; row <= lastRow; row++) rows.push(Math.round(row * tick * 1e6) / 1e6);
    const scale = new ContrastScale(maxSize, 4096, 256);
    const histogram = buildHistogram(columns.map((column) => column.cells), rows, scale);
    const lut = buildLut(clipHistogram(histogram), scale, histogram.length);

    ctx.save();
    ctx.beginPath();
    ctx.rect(MARGIN.left, MARGIN.top, innerW, innerH);
    ctx.clip();
    ctx.fillStyle = BOOKMAP_PALETTE[0];
    ctx.fillRect(MARGIN.left, MARGIN.top, innerW, innerH);

    const previous = new Int16Array(rows.length).fill(-1);
    const rowIndex = new Map(rows.map((price, index) => [price, index]));
    for (let columnIndex = 0; columnIndex < columns.length; columnIndex++) {
      const column = columns[columnIndex];
      const x0 = MARGIN.left + x(new Date(column.ts));
      const x1 = MARGIN.left + x(new Date(column.ts + COLUMN_MS));
      const columnWidth = Math.max(1, x1 - x0 + 0.5);
      for (const [price, row] of rowIndex) {
        const size = column.cells.get(price) ?? 0;
        const index = scale.index(size);
        const raw = index < lut.length ? lut[index] : 255;
        // Bookmap extrapolates from the previous column's raw byte, then
        // clamps; the stored value stays raw for the next column.
        const effective =
          columnIndex > 0 && previous[row] !== -1
            ? Math.max(0, Math.min(255, raw + raw - previous[row]))
            : raw;
        previous[row] = raw;
        if (size <= 0) continue;
        const centerY = y(price);
        if (centerY < -4 || centerY > innerH + 4) continue;
        const cellHeight = Math.max(1, Math.abs(y(price - tick / 2) - y(price + tick / 2)));
        ctx.fillStyle = BOOKMAP_PALETTE[effective];
        ctx.fillRect(x0, MARGIN.top + centerY - cellHeight / 2, columnWidth, cellHeight);
      }
    }

    for (const trade of model.trades) {
      const tradeX = x(new Date(trade.ts));
      if (tradeX < 0 || tradeX > innerW) continue;
      const tradeY = y(trade.price);
      if (tradeY < 0 || tradeY > innerH) continue;
      const radius = Math.min(5, 1.5 + Math.sqrt(trade.size) * 0.8);
      ctx.beginPath();
      ctx.arc(MARGIN.left + tradeX, MARGIN.top + tradeY, radius, 0, Math.PI * 2);
      ctx.fillStyle =
        trade.aggressor === "buy"
          ? "rgba(0, 200, 83, 0.9)"
          : trade.aggressor === "sell"
            ? "rgba(255, 61, 61, 0.9)"
            : "rgba(190, 190, 190, 0.85)";
      ctx.fill();
    }
    ctx.restore();

    if (legendMaxRef.current) {
      legendMaxRef.current.textContent =
        maxSize >= 10_000 ? d3.format(".3~s")(maxSize) : d3.format(",.2~f")(maxSize);
    }

    const root = svg.append("g").attr("transform", `translate(${MARGIN.left},${MARGIN.top})`);
    const yAxis = d3
      .axisRight(y)
      .tickValues(priceTicks(priceDomain, tick, Math.max(2, Math.floor(innerH / 26))))
      .tickSize(3)
      .tickPadding(3)
      .tickFormat((value) => {
        const decimals = tick >= 1 ? 0 : tick >= 0.01 ? 2 : 4;
        return d3.format(`,.${decimals}f`)(Number(value));
      });
    styleAxis(root.append("g").attr("transform", `translate(${innerW},0)`).call(yAxis));

    const timeFormat = d3.timeFormat(lastTs - firstTs > 86_400_000 ? "%m-%d %H:%M" : "%H:%M:%S");
    const xAxis = d3
      .axisBottom(x)
      .ticks(Math.max(2, Math.floor(innerW / 90)))
      .tickSize(3)
      .tickPadding(3)
      .tickFormat((value) => timeFormat(value instanceof Date ? value : new Date(Number(value))));
    styleAxis(root.append("g").attr("transform", `translate(0,${innerH})`).call(xAxis));
  }, []);

  useEffect(() => {
    render();
  }, [render, version]);

  useEffect(() => {
    const container = containerRef.current;
    if (!container) return;
    let frame = 0;
    const observer = new ResizeObserver(() => {
      if (frame !== 0) return;
      frame = requestAnimationFrame(() => {
        frame = 0;
        render();
      });
    });
    observer.observe(container);
    return () => {
      observer.disconnect();
      if (frame !== 0) cancelAnimationFrame(frame);
    };
  }, [render]);

  const statusLabel = status === "waiting" ? "connecting" : status;

  return (
    <div className="flex flex-col h-full">
      <div className="flex items-center gap-1.5 px-1.5 py-1 shrink-0 text-[9px] uppercase tracking-wider">
        <span className="amber text-[10px]">
          <span ref={symbolRef}>ES</span> depth
        </span>
        <span className={status === "live" ? "up" : "dim"}>{statusLabel}</span>
        <span className="ml-auto dim">resting size</span>
        <span className="h-2 w-16 border border-[#2a2a2a]" style={{ background: DEPTH_LEGEND_GRADIENT }} />
        <span ref={legendMaxRef} className="dim">
          0
        </span>
        <span className="ml-1.5 flex items-center gap-1 dim">
          <span className="inline-block w-1.5 h-1.5 rounded-full" style={{ background: "var(--up)" }} />
          buy
        </span>
        <span className="flex items-center gap-1 dim">
          <span className="inline-block w-1.5 h-1.5 rounded-full" style={{ background: "var(--down)" }} />
          sell
        </span>
      </div>
      <div ref={containerRef} className="flex-1 min-h-0 relative">
        <canvas ref={canvasRef} className="absolute inset-0" />
        <svg ref={svgRef} className="absolute inset-0 pointer-events-none" />
        {version === 0 && (
          <div className="absolute inset-0 flex items-center justify-center dim text-[10px]">
            waiting for depth…
          </div>
        )}
      </div>
    </div>
  );
}
