import { describe, expect, it } from "vitest";
import { mapWithConcurrency } from "../src/bounded-concurrency.ts";

describe("mapWithConcurrency", () => {
  it("returns results in input order even when later items finish first", async () => {
    const results = await mapWithConcurrency([30, 5, 15], 3, async (delay, index) => {
      await new Promise((resolve) => setTimeout(resolve, delay));
      return `${index}:${delay}`;
    });

    expect(results).toEqual(["0:30", "1:5", "2:15"]);
  });

  it("never runs more than the limit at once", async () => {
    let running = 0;
    let peak = 0;
    await mapWithConcurrency([...Array(10).keys()], 3, async () => {
      running += 1;
      peak = Math.max(peak, running);
      await new Promise((resolve) => setImmediate(resolve));
      running -= 1;
    });

    expect(peak).toBe(3);
  });

  it("treats a limit below one as one", async () => {
    let running = 0;
    let peak = 0;
    await mapWithConcurrency([1, 2, 3], 0, async () => {
      running += 1;
      peak = Math.max(peak, running);
      await new Promise((resolve) => setImmediate(resolve));
      running -= 1;
    });

    expect(peak).toBe(1);
  });

  it("returns an empty array for no items without calling the mapper", async () => {
    let calls = 0;

    await expect(mapWithConcurrency([], 4, async () => calls++)).resolves.toEqual([]);
    expect(calls).toBe(0);
  });

  it("starts no further items after a failure", async () => {
    let calls = 0;

    await expect(
      mapWithConcurrency([...Array(20).keys()], 2, async (value) => {
        calls += 1;
        await new Promise((resolve) => setImmediate(resolve));
        if (value === 1) throw new Error("stat failed");
        return value;
      }),
    ).rejects.toThrow("stat failed");
    // Let a worker that was still running finish its item, so a loop that keeps scheduling would show here.
    await new Promise((resolve) => setTimeout(resolve, 50));
    expect(calls).toBeLessThanOrEqual(3);
  });

  it("rejects with the first mapper failure", async () => {
    await expect(
      mapWithConcurrency([1, 2, 3], 2, async (value) => {
        if (value === 2) throw new Error("stat failed");
        return value;
      }),
    ).rejects.toThrow("stat failed");
  });
});
