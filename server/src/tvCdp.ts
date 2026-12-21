// Read-only bridge from the terminal to TradingView Desktop over CDP.
//
// The agent-facing MCP mount is session-scoped; the terminal needs its own
// path. Node 22 ships a global WebSocket, so no dependency is added. Only
// read-only page expressions are exposed here -- no order, no chart mutation.

type WsLike = {
  send(data: string): void;
  close(): void;
  addEventListener(type: string, cb: (ev: { data?: unknown; message?: string }) => void): void;
};

type Target = {
  id: string;
  type: string;
  title: string;
  url: string;
  webSocketDebuggerUrl: string;
};

const CDP_BASE = process.env.TV_CDP_URL ?? "http://100.86.0.72:9224";

async function chartTarget(): Promise<Target> {
  const r = await fetch(`${CDP_BASE}/json/list`);
  const list = (await r.json()) as Target[];
  const t = list.find((x) => x.type === "page" && /tradingview\.com\/chart/.test(x.url));
  if (!t) throw new Error("no TradingView chart target on CDP");
  return t;
}

// The page has no global `api`/`chart`; the MCP wrapper binds them per call.
function pageExpr(expr: string): string {
  return `(async () => { const api = window.TradingViewApi; const chart = api && api.activeChart(); return (${expr}); })()`;
}

export async function evaluate(expression: string): Promise<unknown> {
  const target = await chartTarget();
  // Node 22 exposes WebSocket at runtime; the server tsconfig's lib omits it.
  type WsCtor = new (url: string) => WsLike;
  const WebSocketCtor = (globalThis as unknown as { WebSocket: WsCtor }).WebSocket;
  const ws = new WebSocketCtor(target.webSocketDebuggerUrl);
  const { promise, resolve, reject } = Promise.withResolvers<unknown>();
  const timer = setTimeout(() => reject(new Error("CDP evaluate timed out")), 15_000);
  try {
    ws.addEventListener("error", () => reject(new Error("CDP websocket error")));
    ws.addEventListener("message", (ev) => {
      const msg = JSON.parse(String(ev.data ?? ev.message ?? "{}"));
      if (msg.id !== 1) return;
      if (msg.error) {
        reject(new Error(msg.error.message));
        return;
      }
      const res = msg.result;
      if (res?.exceptionDetails) {
        reject(new Error(res.exceptionDetails.text ?? "page exception"));
        return;
      }
      resolve(res?.result?.value);
    });
    ws.addEventListener("open", () => {
      ws.send(JSON.stringify({
        id: 1,
        method: "Runtime.evaluate",
        params: { expression: pageExpr(expression), awaitPromise: true, returnByValue: true },
      }));
    });
    return await promise;
  } finally {
    clearTimeout(timer);
    ws.close();
  }
}

const CHART_STATE = `(() => {
  if (!api) throw new Error('window.TradingViewApi is not available on this page yet');
  if (!chart) throw new Error('TradingViewApi.activeChart() returned nothing');
  let studies = null;
  try { studies = chart.getAllStudies(); } catch (e) { studies = null; }
  let ext = null;
  try { ext = chart.symbolExt(); } catch (e) { ext = null; }
  let layoutName = null;
  try { layoutName = typeof api.layoutName === 'function' ? api.layoutName() : null; } catch (e) { layoutName = null; }
  return {
    layout_name: layoutName,
    symbol: chart.symbol(),
    symbolExt: ext,
    resolution: chart.resolution(),
    chartType: chart.chartType(),
    study_count: Array.isArray(studies) ? studies.length : null,
  };
})()`;

const STUDIES = `(() => {
  if (!chart) throw new Error('no active chart');
  const out = [];
  for (const s of chart.getAllStudies()) {
    const entry = { id: s.id, name: s.name };
    let st = null;
    try { st = chart.getStudyById(s.id); } catch (e) {}
    if (st) {
      try { const t = st.title(); if (t && t !== s.name) entry.title = t; } catch (e) {}
    }
    out.push(entry);
  }
  return out;
})()`;

const LAYOUTS = `(async () => {
  if (!api) throw new Error('window.TradingViewApi is not available on this page yet');
  if (typeof api.getSavedCharts !== 'function') throw new Error('getSavedCharts is not available');
  const list = await api.getSavedCharts();
  return Array.isArray(list) ? list : [];
})()`;

export function barsExpression(count: number): string {
  const n = Math.max(1, Math.min(500, Math.trunc(count)));
  return `(() => {
  let count = ${n};
  if (!api) throw new Error('window.TradingViewApi is not available on this page yet');
  const w = api._activeChartWidgetWV && api._activeChartWidgetWV.value();
  const cw = w && w._chartWidget;
  if (!cw || typeof cw.model !== 'function') throw new Error('chart widget model is not reachable on this build');
  const ms = cw.model().mainSeries();
  const bars = ms.bars();
  const first = bars.firstIndex(), last = bars.lastIndex();
  if (first === null || last === null || last < first) return { symbol: ms.symbol(), resolution: ms.interval(), available: 0, bars: [] };
  const available = last - first + 1;
  const n = Math.min(count, available);
  const out = [];
  for (let i = last - n + 1; i <= last; i++) {
    const v = bars.valueAt(i);
    if (!v) continue;
    out.push(v.slice(0, 6));
  }
  let invalid = null;
  try { invalid = typeof ms.isSymbolInvalid === 'function' ? Boolean(ms.isSymbolInvalid()) : null; } catch (e) { invalid = null; }
  return { symbol: ms.symbol(), resolution: ms.interval(), available, symbol_invalid: invalid, bars: out };
})()`;
}

export const tv = {
  chartState: () => evaluate(CHART_STATE),
  studies: () => evaluate(STUDIES),
  layouts: () => evaluate(LAYOUTS),
  bars: (count: number) => evaluate(barsExpression(count)),
};
