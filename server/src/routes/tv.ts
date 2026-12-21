import { Router, type Request, type Response } from "express";
import { tv } from "../tvCdp.js";

// Read-only TradingView state for the terminal. Mutating chart/order tools are
// deliberately not exposed here; they stay on the agent's guarded MCP path.
export const tvRouter = Router();

async function run(res: Response, fn: () => Promise<unknown>): Promise<void> {
  try {
    res.status(200).json(await fn());
  } catch (err) {
    res.status(502).json({ error: err instanceof Error ? err.message : String(err) });
  }
}

tvRouter.get("/tv/state", (_req: Request, res: Response) =>
  run(res, async () => ({
    chart: await tv.chartState(),
    studies: await tv.studies(),
    layouts: await tv.layouts(),
  })),
);

tvRouter.get("/tv/bars", (req: Request, res: Response) => {
  const n = Math.max(1, Math.min(500, Number(req.query.count) || 50));
  return run(res, () => tv.bars(n));
});
