/** File-system calls kept in flight by discovery and freshness checks: enough to hide latency, few enough for libuv's pool. */
export const FILE_IO_CONCURRENCY = 32;

/**
 * Maps items through an async function with at most `limit` calls in flight and returns results in input order.
 * After the first rejection no further items start; the returned promise rejects with that error.
 */
export async function mapWithConcurrency<T, R>(
  items: readonly T[],
  limit: number,
  map: (item: T, index: number) => Promise<R>,
): Promise<R[]> {
  const results = new Array<R>(items.length);
  let next = 0;
  let failed = false;
  const worker = async (): Promise<void> => {
    while (!failed && next < items.length) {
      const index = next++;
      try {
        results[index] = await map(items[index], index);
      } catch (error) {
        failed = true;
        throw error;
      }
    }
  };
  await Promise.all(Array.from({ length: Math.min(Math.max(1, limit), items.length) }, worker));
  return results;
}
