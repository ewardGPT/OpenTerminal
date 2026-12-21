import { Router, type Response } from "express";

// Local Python backend (research/pricing_service.py) serving the pricing zoo
// and OpenBB data. Kept server-side so the browser only talks to this API.
const PY_API = process.env.PY_API ?? "http://127.0.0.1:4200";

export const pricingRouter = Router();

async function proxy(res: Response, path: string, timeoutMs: number) {
  try {
    const upstream = await fetch(`${PY_API}${path}`, {
      signal: AbortSignal.timeout(timeoutMs),
    });
    const body = await upstream.text();
    res.status(upstream.status).type("application/json").send(body);
  } catch (err) {
    const detail = err instanceof Error ? err.message : String(err);
    console.error("[pricing]", path, detail);
    res.status(502).json({ error: "Pricing/OpenBB backend unavailable" });
  }
}

pricingRouter.get("/pricing/:symbol", (req, res) => {
  const qs = req.originalUrl.includes("?") ? req.originalUrl.slice(req.originalUrl.indexOf("?")) : "";
  return proxy(res, `/pricing/${encodeURIComponent(req.params.symbol)}${qs}`, 120_000);
});

pricingRouter.get("/openbb/quote/:symbol", (req, res) =>
  proxy(res, `/openbb/quote/${encodeURIComponent(req.params.symbol)}`, 30_000),
);

pricingRouter.get("/openbb/flow/:symbol", (req, res) =>
  proxy(res, `/openbb/flow/${encodeURIComponent(req.params.symbol)}`, 30_000),
);

pricingRouter.get("/flow/order/:symbol", (req, res) =>
  proxy(res, `/flow/order/${encodeURIComponent(req.params.symbol)}`, 30_000),
);

pricingRouter.get("/flow/options/:symbol", (req, res) => {
  const qs = req.originalUrl.includes("?") ? req.originalUrl.slice(req.originalUrl.indexOf("?")) : "";
  return proxy(res, `/flow/options/${encodeURIComponent(req.params.symbol)}${qs}`, 60_000);
});

pricingRouter.get("/openbb/macro", (_req, res) => proxy(res, "/openbb/macro", 30_000));

pricingRouter.get("/paper/pnl", (_req, res) => proxy(res, "/paper/pnl", 30_000));

pricingRouter.get("/pipeline", (_req, res) => proxy(res, "/pipeline", 30_000));
