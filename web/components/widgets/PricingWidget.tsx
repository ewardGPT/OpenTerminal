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

type FlowData = {
  callVolume: number;
  putVolume: number;
  pcVolumeRatio: number | null;
  pcOIRatio: number | null;
  netPremium: number;
  gexBn: number;
  callGexBn: number;
  putGexBn: number;
  gammaRegime: string;
};

type OrderFlow = {
  volumeRatio: number | null;
  flowRatio: number | null;
  dollarVolume: number;
  upVolume: number;
  downVolume: number;
};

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
  flow?: FlowData;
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

const DEFAULT_UNDERLYING = "QQQ";
const QUICK_UNDERLYINGS = ["QQQ", "SPY"] as const;

export default function PricingWidget() {
  const [underlying, setUnderlying] = useState<string>(DEFAULT_UNDERLYING);
  const symbol = underlying.trim().toUpperCase() || DEFAULT_UNDERLYING;

  const pricing = useQuery({
    queryKey: ["pricing", symbol],
    queryFn: () => apiGet<PricingData>(`/api/pricing/${symbol}`),
    refetchInterval: 120_000,
    retry: 1,
  });
  const quote = useQuery({
    queryKey: ["openbb-quote", symbol],
    queryFn: () => apiGet<Quote>(`/api/openbb/quote/${symbol}`),
    refetchInterval: 30_000,
    retry: 1,
  });
  const macro = useQuery({
    queryKey: ["openbb-macro"],
    queryFn: () => apiGet<Macro>("/api/openbb/macro"),
    refetchInterval: 60_000,
    retry: 1,
  });
  const orderFlow = useQuery({
    queryKey: ["openbb-flow", symbol],
    queryFn: () => apiGet<OrderFlow>(`/api/openbb/flow/${symbol}`),
    refetchInterval: 30_000,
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

      <div className="grid grid-cols-2 gap-1 border-t border-[var(--border)] px-2 py-1">
        <div>
          <div className="dim text-[9px] uppercase">Options flow</div>
          {d?.flow ? (
            <>
              <div>P/C vol <span className="amber">{d.flow.pcVolumeRatio?.toFixed(2) ?? "–"}</span> · P/C OI <span className="amber">{d.flow.pcOIRatio?.toFixed(2) ?? "–"}</span></div>
              <div>Net prem <span className={d.flow.netPremium >= 0 ? "up" : "down"}>${fmt(d.flow.netPremium / 1e6, 2)}M</span></div>
              <div>GEX <span className={d.flow.gexBn >= 0 ? "up" : "down"}>{fmt(d.flow.gexBn, 2)}B</span> <span className="dim">{d.flow.gammaRegime}</span></div>
            </>
          ) : <div className="dim">chain flow…</div>}
        </div>
        <div>
          <div className="dim text-[9px] uppercase">Order flow</div>
          {orderFlow.data ? (
            <>
              <div>Vol <span className="amber">{orderFlow.data.volumeRatio?.toFixed(2) ?? "–"}×</span> 20d</div>
              <div>Up/Dn <span className={(orderFlow.data.flowRatio ?? 0) >= 0 ? "up" : "down"}>{orderFlow.data.flowRatio?.toFixed(2) ?? "–"}</span></div>
              <div>$ vol <span className="amber">${fmt(orderFlow.data.dollarVolume / 1e9, 2)}B</span></div>
            </>
          ) : <div className="dim">tape…</div>}
        </div>
      </div>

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
