"use client";

import { useQuery } from "@tanstack/react-query";
import { apiGet, fmt } from "../../lib/api";

type Stage = { name: string; paper: number; clean: number };

type Pipeline = {
  updated: string;
  paper: {
    signals: number;
    fills: number;
    trades: number;
    lastSignal: { timestamp: string; strategy: string; direction: number } | null;
  };
  clean: { signals: number; alerts: number; fills: number; runner: boolean; practice: boolean };
  shadow: { label: string | null; sessions: number | null; updated: string | null };
  stages: Stage[];
};

function Bar({ value, max, color }: { value: number; max: number; color: string }) {
  const pct = max > 0 ? Math.max(2, (value / max) * 100) : 0;
  return (
    <div className="h-2 flex-1 bg-[var(--surface)]">
      <div className="h-2" style={{ width: `${pct}%`, background: color }} />
    </div>
  );
}

export default function PipelineWidget() {
  const { data, error } = useQuery({
    queryKey: ["pipeline"],
    queryFn: () => apiGet<Pipeline>("/api/pipeline"),
    refetchInterval: 15_000,
    retry: 1,
  });

  if (error) return <div className="p-2 down">Pipeline: {(error as Error).message}</div>;
  if (!data) return <div className="p-2 dim">Loading pipeline…</div>;

  const max = Math.max(1, ...data.stages.flatMap((s) => [s.paper, s.clean]));
  const ls = data.paper.lastSignal;

  return (
    <div className="flex flex-col text-[11px]">
      <div className="flex items-center gap-2 px-2 py-1 border-b border-[var(--border)]">
        <span className={data.clean.runner ? "up" : "dim"}>{data.clean.runner ? "RUNNER LIVE" : "runner idle"}</span>
        <span className={data.clean.practice ? "up" : "dim"}>{data.clean.practice ? "PRACTICE LIVE" : "practice idle"}</span>
        <span className="dim ml-auto">{data.shadow.label ?? "no shadow"}</span>
      </div>

      <div className="px-2 py-1">
        <div className="dim text-[9px] uppercase mb-1">Stages · paper / clean</div>
        {data.stages.map((s) => (
          <div key={s.name} className="mb-1">
            <div className="flex justify-between">
              <span className="uppercase">{s.name}</span>
              <span className="dim">{s.paper} / {s.clean}</span>
            </div>
            <div className="flex gap-1">
              <Bar value={s.paper} max={max} color="var(--amber)" />
              <Bar value={s.clean} max={max} color="var(--c2, var(--up))" />
            </div>
          </div>
        ))}
      </div>

      <div className="border-t border-[var(--border)] px-2 py-1">
        <div className="dim text-[9px] uppercase mb-1">Last signal</div>
        {ls ? (
          <div className="flex justify-between">
            <span>{ls.strategy}</span>
            <span className={ls.direction >= 0 ? "up" : "down"}>{ls.direction >= 0 ? "LONG" : "SHORT"}</span>
          </div>
        ) : <div className="dim">none</div>}
        {ls && <div className="dim">{ls.timestamp}</div>}
      </div>

      <div className="mt-auto border-t border-[var(--border)] px-2 py-1 dim flex justify-between">
        <span>paper {fmt(data.paper.signals, 0)} sig · {fmt(data.paper.fills, 0)} fills · {fmt(data.paper.trades, 0)} trades</span>
        <span>{data.updated.slice(11, 19)}Z</span>
      </div>
    </div>
  );
}
