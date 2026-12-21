"use client";

import { useQuery } from "@tanstack/react-query";
import {
  Area,
  AreaChart,
  CartesianGrid,
  ResponsiveContainer,
  Tooltip,
  XAxis,
  YAxis,
} from "recharts";
import { apiGet, fmt } from "../../lib/api";

type Daily = { date: string; pnl: number; equity: number };
type Trade = { id: number; et_date: string; pnl_dollars: number; exit_reason: string };

type PaperPnl = {
  available: boolean;
  updated?: string | null;
  stats?: {
    totalPnl: number;
    maxDrawdown: number;
    wins: number;
    losses: number;
    winRate: number | null;
    trades: number;
    signals: number;
    fills: number;
  };
  lastDay?: { date: string; total_pnl: number; num_trades: number; win_count: number; loss_count: number } | null;
  daily?: Daily[];
  recentTrades?: Trade[];
};

export default function PaperPnlWidget() {
  const { data, error } = useQuery({
    queryKey: ["paper-pnl"],
    queryFn: () => apiGet<PaperPnl>("/api/paper/pnl"),
    refetchInterval: 30_000,
    retry: 1,
  });

  if (error) return <div className="p-2 down">Paper PnL: {(error as Error).message}</div>;
  if (!data) return <div className="p-2 dim">Loading paper ledger…</div>;
  if (!data.available || !data.stats) return <div className="p-2 dim">No paper ledger found.</div>;

  const st = data.stats;
  const curve = data.daily ?? [];
  const trades = data.recentTrades ?? [];

  return (
    <div className="flex flex-col text-[11px]">
      <div className="grid grid-cols-4 gap-1 px-2 py-1 border-b border-[var(--border)]">
        {[
          ["TOTAL PNL", `$${fmt(st.totalPnl, 0)}`, st.totalPnl >= 0 ? "up" : "down"],
          ["MAX DD", `$${fmt(st.maxDrawdown, 0)}`, "down"],
          ["WIN RATE", st.winRate === null ? "–" : `${fmt(st.winRate * 100, 1)}%`, "amber"],
          ["TRADES", fmt(st.trades, 0), "text"],
        ].map(([label, value, cls]) => (
          <div key={String(label)}>
            <div className="dim text-[9px] uppercase">{label}</div>
            <div className={String(cls)}>{value}</div>
          </div>
        ))}
      </div>

      <div className="h-32 px-1">
        <ResponsiveContainer width="100%" height="100%">
          <AreaChart data={curve} margin={{ top: 4, right: 8, bottom: 0, left: -18 }}>
            <CartesianGrid stroke="var(--border)" strokeDasharray="2 4" />
            <XAxis dataKey="date" tick={{ fontSize: 8 }} minTickGap={40} />
            <YAxis tick={{ fontSize: 8 }} />
            <Tooltip contentStyle={{ fontSize: 10 }} />
            <Area type="monotone" dataKey="equity" stroke="var(--amber)" fill="var(--amber)"
              fillOpacity={0.12} isAnimationActive={false} />
          </AreaChart>
        </ResponsiveContainer>
      </div>

      <div className="border-t border-[var(--border)] px-2 py-1">
        <div className="dim text-[9px] uppercase mb-1">Recent trades</div>
        {trades.map((t) => (
          <div key={t.id} className="flex justify-between border-t border-[var(--border)] py-[1px]">
            <span className="dim">{t.et_date}</span>
            <span className="truncate mx-1">{t.exit_reason}</span>
            <span className={t.pnl_dollars >= 0 ? "up" : "down"}>${fmt(t.pnl_dollars, 0)}</span>
          </div>
        ))}
      </div>

      <div className="mt-auto border-t border-[var(--border)] px-2 py-1 dim flex justify-between">
        <span>{st.signals} signals · {st.fills} fills</span>
        <span>{data.updated ?? "–"}</span>
      </div>
    </div>
  );
}
