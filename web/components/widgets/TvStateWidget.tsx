"use client";

import { useQuery } from "@tanstack/react-query";
import { apiGet, fmt } from "../../lib/api";

type Study = { id: string; name: string; title?: string };
type Layout = { id?: number; name?: string; symbol?: string };
type Chart = {
  symbol: string;
  resolution: string;
  chartType?: number;
  study_count: number | null;
  layout_name: string | null;
  symbolExt?: { description?: string };
};
type TvState = { chart: Chart; studies: Study[]; layouts: Layout[] };
type TvBars = { symbol: string; resolution: string; bars: number[][] };

export default function TvStateWidget() {
  const state = useQuery({
    queryKey: ["tv-state"],
    queryFn: () => apiGet<TvState>("/api/tv/state"),
    refetchInterval: 15_000,
    retry: 1,
  });
  const bars = useQuery({
    queryKey: ["tv-bars"],
    queryFn: () => apiGet<TvBars>("/api/tv/bars?count=30"),
    refetchInterval: 15_000,
    retry: 1,
  });

  const c = state.data?.chart;
  const recent = (bars.data?.bars ?? []).slice(-7).reverse();

  return (
    <div className="flex flex-col text-[11px]">
      <div className="flex items-center gap-2 px-2 py-1 border-b border-[var(--border)]">
        <span className="amber">{c ? c.symbol : "…"}</span>
        <span className="dim">{c ? `${c.resolution} · ${c.layout_name ?? "layout"}` : ""}</span>
        <span className="dim ml-auto">{c?.study_count ?? "–"} studies</span>
      </div>

      {state.error ? (
        <div className="p-2 down">TradingView: {(state.error as Error).message}</div>
      ) : (
        <>
          <div className="px-2 py-1">
            <div className="dim text-[9px] uppercase mb-1">Studies</div>
            <div className="flex flex-wrap gap-x-2">
              {(state.data?.studies ?? []).map((s) => (
                <span key={s.id}>{s.title ?? s.name}</span>
              ))}
            </div>
          </div>

          <div className="px-2 py-1 border-t border-[var(--border)]">
            <div className="dim text-[9px] uppercase mb-1">Last bars</div>
            <table className="w-full">
              <tbody>
                {recent.map((b) => (
                  <tr key={b[0]}>
                    <td className="dim">{new Date(b[0] * 1000).toISOString().slice(5, 16)}</td>
                    <td className="text-right">{fmt(b[2], 2)}</td>
                    <td className="text-right">{fmt(b[3], 2)}</td>
                    <td className={`text-right ${b[4] >= b[1] ? "up" : "down"}`}>{fmt(b[4], 2)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>

          <div className="mt-auto border-t border-[var(--border)] px-2 py-1">
            <div className="dim text-[9px] uppercase mb-1">Saved layouts</div>
            <div className="flex flex-wrap gap-x-2">
              {(state.data?.layouts ?? []).slice(0, 8).map((l, i) => (
                <span key={l.id ?? i}>{l.name ?? l.id ?? "layout"}</span>
              ))}
            </div>
          </div>
        </>
      )}
    </div>
  );
}
