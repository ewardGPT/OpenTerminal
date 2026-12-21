"use client";

import { useQuery } from "@tanstack/react-query";
import { useState } from "react";
import { Bar, BarChart, Cell, ResponsiveContainer, Tooltip, XAxis, YAxis } from "recharts";
import { apiGet, fmt } from "../../lib/api";

type OptionsFlow = {
  symbol: string;
  expiry: string;
  forward: number;
  nContracts: number;
  callVolume: number;
  putVolume: number;
  pcVolumeRatio: number | null;
  callOI: number;
  putOI: number;
  pcOIRatio: number | null;
  callPremium: number;
  putPremium: number;
  netPremium: number;
  gexBn: number;
  callGexBn: number;
  putGexBn: number;
  gammaRegime: string;
};

const DEFAULT_UNDERLYING = "QQQ";
const QUICK_UNDERLYINGS = ["QQQ", "SPY"] as const;

export default function OptionsFlowWidget() {
  const [underlying, setUnderlying] = useState<string>(DEFAULT_UNDERLYING);
  const symbol = underlying.trim().toUpperCase() || DEFAULT_UNDERLYING;
  const { data, error } = useQuery({
    queryKey: ["options-flow", symbol],
    queryFn: () => apiGet<OptionsFlow>(`/api/flow/options/${symbol}`),
    refetchInterval: 60_000,
    retry: 1,
  });

  const bars = data
    ? [
        { side: "CALL", volume: data.callVolume, fill: "var(--up)" },
        { side: "PUT", volume: data.putVolume, fill: "var(--down)" },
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
        {data && <span className="dim ml-auto">{data.expiry} · {data.nContracts} K</span>}
        {data && <span className={`ml-2 ${data.gammaRegime === "POS_GAMMA" ? "up" : "down"}`}>{data.gammaRegime}</span>}
      </div>

      {error ? (
        <div className="p-2 down">Options flow: {(error as Error).message}</div>
      ) : !data ? (
        <div className="p-2 dim">Loading chain flow…</div>
      ) : (
        <>
          <div className="grid grid-cols-4 gap-1 px-2 py-1">
            {[
              ["P/C VOL", data.pcVolumeRatio, "amber"],
              ["P/C OI", data.pcOIRatio, "amber"],
              ["NET PREM", data.netPremium / 1e6, data.netPremium >= 0 ? "up" : "down"],
              ["GEX $B", data.gexBn, data.gexBn >= 0 ? "up" : "down"],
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
            <div>Calls <span className="up">{fmt(data.callVolume, 0)}</span> vol · <span className="up">{fmt(data.callGexBn, 2)}B</span> GEX</div>
            <div>Puts <span className="down">{fmt(data.putVolume, 0)}</span> vol · <span className="down">{fmt(data.putGexBn, 2)}B</span> GEX</div>
            <div className="dim">Call prem ${fmt(data.callPremium / 1e6, 2)}M</div>
            <div className="dim">Put prem ${fmt(data.putPremium / 1e6, 2)}M</div>
          </div>
        </>
      )}
    </div>
  );
}
