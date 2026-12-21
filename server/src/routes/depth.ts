import { Router } from "express";
import { promises as fs } from "node:fs";
import type { FileHandle } from "node:fs/promises";
import { StringDecoder } from "node:string_decoder";
import { setTimeout as delay } from "node:timers/promises";

// Tails the JSONL file written by the Bookmap depth exporter and forwards
// each complete line to the browser over SSE. The file is appended to by
// another process, so this follows it instead of reading it once.
export const depthRouter = Router();

const DEFAULT_EXPORT_FILE = "/tmp/bookmap-depth.jsonl";
const READ_CHUNK = 64 * 1024;
const DEFAULT_BACKLOG_BYTES = 1024 * 1024;
const DEFAULT_POLL_MS = 250;
const KEEPALIVE_MS = 15_000;

export type JsonlTailOptions = {
  signal?: AbortSignal;
  pollMs?: number;
  /** How much of an existing file to replay before following new lines. */
  backlogBytes?: number;
};

/**
 * Follow a JSONL file, yielding only newline-terminated lines.
 *
 * - A file that does not exist yet is polled for rather than treated as an error.
 * - A partial trailing line stays buffered until its newline arrives.
 * - Starting inside the backlog window drops the partial first line.
 * - A truncated file restarts from byte 0.
 */
export async function* tailJsonl(
  filePath: string,
  options: JsonlTailOptions = {}
): AsyncGenerator<string> {
  const { signal, pollMs = DEFAULT_POLL_MS, backlogBytes = DEFAULT_BACKLOG_BYTES } = options;
  const chunk = Buffer.alloc(READ_CHUNK);
  let decoder = new StringDecoder("utf8");
  let handle: FileHandle | undefined;
  let position = 0;
  let buffer = "";
  let skippingPartialLine = false;

  try {
    while (!signal?.aborted) {
      if (!handle) {
        try {
          handle = await fs.open(filePath, "r");
          const { size } = await handle.stat();
          position = Math.max(0, size - backlogBytes);
          skippingPartialLine = position > 0;
          buffer = "";
          decoder = new StringDecoder("utf8");
        } catch (err) {
          if ((err as NodeJS.ErrnoException).code !== "ENOENT") throw err;
          await delay(pollMs, undefined, { signal }).catch(() => {});
          continue;
        }
      }

      const { bytesRead } = await handle.read(chunk, 0, chunk.length, position);
      if (bytesRead === 0) {
        const { size } = await handle.stat();
        if (size < position) {
          // Truncated or replaced: replay from the start of the new content.
          position = 0;
          buffer = "";
          skippingPartialLine = false;
          decoder = new StringDecoder("utf8");
          continue;
        }
        await delay(pollMs, undefined, { signal }).catch(() => {});
        continue;
      }

      position += bytesRead;
      buffer += decoder.write(chunk.subarray(0, bytesRead));

      let newline = buffer.indexOf("\n");
      while (newline >= 0) {
        const line = buffer.slice(0, newline).replace(/\r$/, "");
        buffer = buffer.slice(newline + 1);
        newline = buffer.indexOf("\n");
        if (skippingPartialLine) {
          skippingPartialLine = false;
          continue;
        }
        if (line.trim()) yield line;
      }
    }
  } finally {
    await handle?.close();
  }
}

depthRouter.get("/depth/stream", async (req, res) => {
  const filePath = process.env.BOOKMAP_EXPORT_FILE ?? DEFAULT_EXPORT_FILE;

  res.status(200).set({
    "Content-Type": "text/event-stream",
    "Cache-Control": "no-cache, no-transform",
    Connection: "keep-alive",
    "X-Accel-Buffering": "no",
  });
  res.flushHeaders();
  res.write(": connected\n\n");

  const controller = new AbortController();
  const stop = () => controller.abort();
  req.on("close", stop);
  res.on("close", stop);

  const keepalive = setInterval(() => {
    if (!controller.signal.aborted) res.write(": ping\n\n");
  }, KEEPALIVE_MS);
  keepalive.unref();

  try {
    for await (const line of tailJsonl(filePath, { signal: controller.signal })) {
      if (controller.signal.aborted) break;
      res.write(`data: ${line}\n\n`);
    }
  } catch (err) {
    if (!controller.signal.aborted) {
      const detail = err instanceof Error ? err.message : String(err);
      console.error("[depth]", detail);
      res.write(`event: error\ndata: ${JSON.stringify({ error: "depth stream failed" })}\n\n`);
    }
  } finally {
    clearInterval(keepalive);
    req.off("close", stop);
    res.off("close", stop);
    res.end();
  }
});
