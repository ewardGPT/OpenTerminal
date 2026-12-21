"use client";

import { useQuery } from "@tanstack/react-query";
import { useState } from "react";
import { Bar, BarChart, Cell, ResponsiveContainer, Tooltip, XAxis, YAxis } from "recharts";
import { apiGet, fmt } from "../../lib/api";

type OrderFlow = {
  symbol: string;
  volume: number;
  avgVolume20: number;
  volumeRatio: number | null;
  upVolume: number;
  downVolume: number;
  flowRatio: number | null;
  dollarVolume: number;
  date: string;
  source: string;
};

const DEFAULT_UNDERLYING = "QQQ";
const QUICK_UNDERLYINGS = ["QQQ", "SPY"] as const;

export default function OrderFlowWidget() {
  const [underlying, setUnderlying] = useState<string>(DEFAULT_UNDERLYING);
  const symbol = underlying.trim().toUpperCase() || DEFAULT_UNDERLYING;
  const { data, error } = useQuery({
    queryKey: ["order-flow", symbol],
    queryFn: () => apiGet<OrderFlow>(`/api/flow/order/${symbol}`),
    refetchInterval: 30_000,
    retry: 1,
  });

  const bars = data
    ? [
        { side: "UP", volume: data.upVolume, fill: "var(--up)" },
        { side: "DOWN", volume: data.downVolume, fill: "var(--down)" },
      ]
    : [];

  return (
    <div className="flex flex-col text-[11px]">
      <div className="flex items-center gap-1 px-2 py-1 border-b border-[var(--border)]">
        <input
          className="w-16 uppercase text-[10px]"
          aria-label="Underlying symbol"
          placeholder="Ticker"
          value={underlying}
          onChange={(e) => setUnderlying(e.target.value.toUpperCase())}
        />
        {QUICK_UNDERLYINGS.map((u) => (
          <button key={u} className={`term-btn ${symbol === u ? "active" : ""}`} onClick={() => setUnderlying(u)}>
            {u}
          </button>
        ))}
        <span className="amber">{symbol}</span>
        {data && <span className="dim ml-auto">{data.date} · {data.source}</span>}
      </div>

      {error ? (
        <div className="p-2 down">Order flow: {(error as Error).message}</div>
      ) : !data ? (
        <div className="p-2 dim">Loading tape…</div>
      ) : (
        <>
          <div className="grid grid-cols-3 gap-1 px-2 py-1">
            {[
              ["VOL / 20D", data.volumeRatio, "amber"],
              ["UP / DOWN", data.flowRatio, (data.flowRatio ?? 0) >= 0 ? "up" : "down"],
              ["$ VOL", data.dollarVolume / 1e9, "amber"],
            ].map(([label, value, cls]) => (
              <div key={String(label)}>
                <div className="dim text-[9px] uppercase">{label}</div>
                <div className={String(cls)}>{value === null ? "–" : fmt(Number(value), 2)}</div>
              </div>
            ))}
          </div>

          <div className="h-20 px-1">
            <ResponsiveContainer width="100%" height="100%">
              <BarChart data={bars} margin={{ top: 4, right: 8, bottom: 0, left: -20 }}>
                <XAxis dataKey="side" tick={{ fontSize: 9 }} />
                <YAxis tick={{ fontSize: 8 }} />
                <Tooltip contentStyle={{ fontSize: 10 }} />
                <Bar dataKey="volume" isAnimationActive={false}>
                  {bars.map((b) => <Cell key={b.side} fill={b.fill} />)}
                </Bar>
              </BarChart>
            </ResponsiveContainer>
          </div>

          <div className="grid grid-cols-2 gap-1 px-2 py-1 border-t border-[var(--border)]">
            <div>Last vol <span className="amber">{fmt(data.volume / 1e6, 1)}M</span></div>
            <div>20d avg <span className="dim">{fmt(data.avgVolume20 / 1e6, 1)}M</span></div>
            <div>Up <span className="up">{fmt(data.upVolume / 1e6, 1)}M</span></div>
            <div>Down <span className="down">{fmt(data.downVolume / 1e6, 1)}M</span></div>
          </div>
        </>
      )}
    </div>
  );
}
