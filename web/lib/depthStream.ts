/** Server-Sent Events -> AsyncIterable adapter used by the depth widget. */

export type SseStreamOptions = {
  signal?: AbortSignal;
  /** Delay before reconnecting after the endpoint closes or fails. */
  retryMs?: number;
};

/**
 * Yield the `data:` payload of every SSE frame from `url`, reconnecting until
 * the signal aborts. Connection failures are retried rather than thrown: the
 * depth widget keeps showing its demo book until live data arrives.
 */
export async function* sseToAsyncIterable(
  url: string,
  options: SseStreamOptions = {}
): AsyncGenerator<string> {
  const { signal, retryMs = 2000 } = options;

  while (!signal?.aborted) {
    try {
      const response = await fetch(url, {
        signal,
        headers: { Accept: "text/event-stream" },
        cache: "no-store",
      });
      if (!response.ok || !response.body) throw new Error(`SSE ${url}: HTTP ${response.status}`);
      yield* parseServerSentEvents(response.body, signal);
    } catch {
      if (signal?.aborted) return;
    }
    if (signal?.aborted) return;
    await delay(retryMs, signal);
  }
}

async function* parseServerSentEvents(
  body: ReadableStream<Uint8Array>,
  signal?: AbortSignal
): AsyncGenerator<string> {
  const reader = body.getReader();
  const decoder = new TextDecoder();
  let buffer = "";
  try {
    while (!signal?.aborted) {
      const { value, done } = await reader.read();
      if (done) return;
      buffer += decoder.decode(value, { stream: true });
      let boundary = /\r?\n\r?\n/.exec(buffer);
      while (boundary) {
        const frame = buffer.slice(0, boundary.index);
        buffer = buffer.slice(boundary.index + boundary[0].length);
        const data = frame
          .split(/\r?\n/)
          .filter((line) => line.startsWith("data:"))
          .map((line) => line.slice(5).replace(/^ /, ""))
          .join("\n");
        if (data) yield data;
        boundary = /\r?\n\r?\n/.exec(buffer);
      }
    }
  } finally {
    await reader.cancel().catch(() => {});
  }
}

function delay(ms: number, signal?: AbortSignal): Promise<void> {
  const { promise, resolve } = Promise.withResolvers<void>();
  if (signal?.aborted) {
    resolve();
    return promise;
  }
  const timer = setTimeout(done, ms);
  function done() {
    clearTimeout(timer);
    signal?.removeEventListener("abort", done);
    resolve();
  }
  signal?.addEventListener("abort", done, { once: true });
  return promise;
}
