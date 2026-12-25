/**
 * Executes an async worker across `items` using a sliding-window concurrency pool.
 * Eliminates head-of-line blocking compared to fixed-size chunked `Promise.all` batches
 * while preserving the original input index order in the returned array.
 */
export async function runWithConcurrency<T, R>(
  items: readonly T[],
  limit: number,
  worker: (item: T, index: number) => Promise<R>
): Promise<R[]> {
  if (items.length === 0) {
    return []
  }

  const concurrency = Math.max(1, Math.min(Math.floor(limit), items.length))
  const results = new Array<R>(items.length)
  let nextIndex = 0

  const runners = Array.from({ length: concurrency }, async () => {
    while (nextIndex < items.length) {
      const current = nextIndex++
      results[current] = await worker(items[current], current)
    }
  })

  await Promise.all(runners)
  return results
}
