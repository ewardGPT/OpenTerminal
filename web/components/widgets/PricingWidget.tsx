"use client";

import { useQuery } from "@tanstack/react-query";
import { useState } from "react";
import {
  Bar,
  BarChart,
  Cell,
  ReferenceLine,
  ResponsiveContainer,
  Tooltip,
  XAxis,
  YAxis,
} from "recharts";
import { apiGet, fmt } from "../../lib/api";

type ModelRow = { model: string; price: number; residual: number };

type PricingData = {
  symbol: string;
  expiry: string;
  n_models: number;
  mid: number;
  fair: number;
  disagreement: number;
  half_spread: number;
  edge: number;
  tradable: boolean;
  reasons: string[];
  size_mult: number;
  veto: boolean;
  strike: number;
  models: ModelRow[];
};

type Quote = {
  symbol: string;
  price: number;
  change: number;
  changePercent: number;
  source: string;
};

type Macro = {
  vix: number;
  curve: Array<{ maturity: string; rate: number; years: number }>;
  source: string;
};

const UNDERLYINGS = ["QQQ", "SPY"] as const;

export default function PricingWidget() {
  const [underlying, setUnderlying] = useState<string>("QQQ");

  const pricing = useQuery({
    queryKey: ["pricing", underlying],
    queryFn: () => apiGet<PricingData>(`/api/pricing/${underlying}`),
    refetchInterval: 120_000,
    retry: 1,
  });
  const quote = useQuery({
    queryKey: ["openbb-quote", underlying],
    queryFn: () => apiGet<Quote>(`/api/openbb/quote/${underlying}`),
    refetchInterval: 30_000,
    retry: 1,
  });
  const macro = useQuery({
    queryKey: ["openbb-macro"],
    queryFn: () => apiGet<Macro>("/api/openbb/macro"),
    refetchInterval: 60_000,
    retry: 1,
  });

  const d = pricing.data;
  const tenY = macro.data?.curve.find((c) => c.maturity === "year_10")?.rate;
  const verdict = d ? (d.tradable ? "CHEAP" : d.edge < -d.half_spread ? "RICH" : "FAIR") : "…";
  const verdictClass = verdict === "CHEAP" ? "up" : verdict === "RICH" ? "down" : "amber";
  const chart = d?.models.map((m) => ({ ...m, fill: m.residual >= 0 ? "var(--up)" : "var(--down)" })) ?? [];

  return (
    <div className="flex flex-col text-[11px]">
      <div className="flex items-center gap-1 px-2 py-1 border-b border-[var(--border)]">
        {UNDERLYINGS.map((u) => (
          <button key={u} className={`term-btn ${underlying === u ? "active" : ""}`} onClick={() => setUnderlying(u)}>
            {u}
          </button>
        ))}
        {d && <span className="dim ml-auto">{d.expiry} · K {fmt(d.strike, 0)}</span>}
        <span className={`ml-2 ${verdictClass}`}>{verdict}</span>
      </div>

      {pricing.error ? (
        <div className="p-2 down">Pricing: {(pricing.error as Error).message}</div>
      ) : !d ? (
        <div className="p-2 dim">Fitting six pricing models… (~10s)</div>
      ) : (
        <>
          <div className="grid grid-cols-4 gap-1 px-2 py-1">
            {[
              ["MID", d.mid, "text"],
              ["FAIR", d.fair, "amber"],
              ["EDGE", d.edge, d.edge >= 0 ? "up" : "down"],
              ["COST", d.half_spread + d.disagreement + 0.1, "dim"],
            ].map(([label, value, cls]) => (
              <div key={String(label)}>
                <div className="dim text-[9px] uppercase">{label}</div>
                <div className={String(cls)}>{fmt(Number(value), 3)}</div>
              </div>
            ))}
          </div>

          <div className="h-28 px-1">
            <ResponsiveContainer width="100%" height="100%">
              <BarChart data={chart} margin={{ top: 4, right: 8, bottom: 0, left: -26 }}>
                <XAxis dataKey="model" tick={{ fontSize: 8 }} interval={0} angle={-20} textAnchor="end" height={28} />
                <YAxis tick={{ fontSize: 8 }} domain={["auto", "auto"]} />
                <Tooltip contentStyle={{ fontSize: 10 }} />
                <ReferenceLine y={d.mid} stroke="var(--amber)" strokeDasharray="3 3" />
                <Bar dataKey="price" isAnimationActive={false}>
                  {chart.map((m) => <Cell key={m.model} fill={m.fill} />)}
                </Bar>
              </BarChart>
            </ResponsiveContainer>
          </div>

          <table className="w-full">
            <thead className="dim text-[9px] uppercase">
              <tr><th className="text-left px-2">Model</th><th className="text-right">Fair</th><th className="text-right px-2">Resid</th></tr>
            </thead>
            <tbody>
              {d.models.map((m) => (
                <tr key={m.model} className="border-t border-[var(--border)]">
                  <td className="px-2">{m.model}</td>
                  <td className="text-right">{fmt(m.price, 3)}</td>
                  <td className={`text-right px-2 ${m.residual >= 0 ? "up" : "down"}`}>{fmt(m.residual, 3)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </>
      )}

      <div className="mt-auto border-t border-[var(--border)] px-2 py-1 flex gap-3">
        <span className="dim text-[9px] uppercase">OpenBB</span>
        {quote.data ? (
          <span>
            {quote.data.symbol} <span className="amber">{fmt(quote.data.price, 2)}</span>{" "}
            <span className={quote.data.change >= 0 ? "up" : "down"}>
              {quote.data.change >= 0 ? "+" : ""}{fmt(quote.data.changePercent, 2)}%
            </span>
          </span>
        ) : <span className="dim">quote…</span>}
        {macro.data && <span>VIX <span className="amber">{fmt(macro.data.vix, 2)}</span></span>}
        {tenY !== undefined && <span>10Y <span className="amber">{fmt(tenY * 100, 2)}%</span></span>}
      </div>
    </div>
  );
}
