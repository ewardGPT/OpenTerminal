import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { promises as fs } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { tailJsonl } from "./depth.js";

/** Read one item; the test timeout catches a tail that never advances. */
async function nextValue<T>(iterator: AsyncIterator<T>): Promise<T> {
  const { value, done } = await iterator.next();
  if (done) throw new Error("tail ended early");
  return value;
}

describe("tailJsonl", () => {
  let dir: string;

  beforeEach(async () => {
    dir = await fs.mkdtemp(join(tmpdir(), "depth-tail-"));
  });

  afterEach(async () => {
    await fs.rm(dir, { recursive: true, force: true });
  });

  it("emits only complete lines and buffers a partial trailing line", async () => {
    const file = join(dir, "depth.jsonl");
    await fs.writeFile(file, '{"n":1}\n{"n":2');
    const controller = new AbortController();
    const tail = tailJsonl(file, { signal: controller.signal, pollMs: 10 });

    expect(await nextValue(tail)).toBe('{"n":1}');

    const pending = nextValue(tail);
    await fs.appendFile(file, "}\n");
    expect(await pending).toBe('{"n":2}');

    controller.abort();
    expect((await tail.next()).done).toBe(true);
  });

  it("waits for a file created after the tail starts", async () => {
    const file = join(dir, "later.jsonl");
    const controller = new AbortController();
    const tail = tailJsonl(file, { signal: controller.signal, pollMs: 10 });

    const pending = nextValue(tail);
    await fs.writeFile(file, '{"late":true}\n');
    expect(await pending).toBe('{"late":true}');

    controller.abort();
    expect((await tail.next()).done).toBe(true);
  });

  it("drops the partial first line when starting inside the backlog window", async () => {
    const file = join(dir, "backlog.jsonl");
    const content = '{"old":1}\n{"kept":2}\n';
    await fs.writeFile(file, content);
    const controller = new AbortController();
    // Start inside the first line: its remainder must be dropped.
    const tail = tailJsonl(file, {
      signal: controller.signal,
      pollMs: 10,
      backlogBytes: content.length - 5,
    });

    expect(await nextValue(tail)).toBe('{"kept":2}');

    controller.abort();
    expect((await tail.next()).done).toBe(true);
  });
});
