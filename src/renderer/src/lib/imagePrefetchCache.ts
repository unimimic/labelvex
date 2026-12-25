const MAX_CACHE_ENTRIES = 8
export const MAX_CACHE_BYTES = 256 * 1024 * 1024 // 256 MB estimated RGBA bitmap budget

interface CachedImageEntry {
  image: HTMLImageElement
  url: string
  estimatedBytes: number
}

interface InflightImageEntry {
  promise: Promise<HTMLImageElement>
  cancel: () => void
}

const decodedCache = new Map<string, CachedImageEntry>()
const inflightLoads = new Map<string, InflightImageEntry>()
let totalEstimatedBytes = 0
let scheduledPrefetchHandle: number | null = null
let pinnedImagePath: string | null = null

export function pinActiveImageInCache(filePath: string | null): void {
  pinnedImagePath = filePath && filePath.length > 0 ? filePath : null
}

export function estimateImageBytes(
  image: Pick<HTMLImageElement, 'naturalWidth' | 'naturalHeight'>
): number {
  const w = Number(image.naturalWidth) || 0
  const h = Number(image.naturalHeight) || 0
  if (w <= 0 || h <= 0) {
    return 0
  }
  return w * h * 4
}

export function getImageCacheStats(): { entries: number; estimatedBytes: number } {
  return {
    entries: decodedCache.size,
    estimatedBytes: totalEstimatedBytes
  }
}

export function buildMediaUrl(filePath: string): string {
  return `labelvex-media://local?path=${encodeURIComponent(filePath)}`
}

function findOldestEvictableKey(protectedPath: string): string | undefined {
  for (const key of decodedCache.keys()) {
    if (key !== protectedPath && key !== pinnedImagePath) {
      return key
    }
  }
  return undefined
}

function touchLru(filePath: string, entry: CachedImageEntry): void {
  const existing = decodedCache.get(filePath)
  if (existing) {
    totalEstimatedBytes = Math.max(0, totalEstimatedBytes - existing.estimatedBytes)
    decodedCache.delete(filePath)
  }
  decodedCache.set(filePath, entry)
  totalEstimatedBytes += entry.estimatedBytes

  while (
    decodedCache.size > MAX_CACHE_ENTRIES ||
    (totalEstimatedBytes > MAX_CACHE_BYTES && decodedCache.size > 1)
  ) {
    const oldestKey = findOldestEvictableKey(filePath)
    if (oldestKey === undefined) {
      break
    }
    const evicted = decodedCache.get(oldestKey)
    decodedCache.delete(oldestKey)
    if (evicted) {
      totalEstimatedBytes = Math.max(0, totalEstimatedBytes - evicted.estimatedBytes)
      evicted.image.src = ''
    }
  }
}

/**
 * Loads and decodes a local image via the `labelvex-media://` streaming protocol,
 * deduplicating concurrent requests and keeping a small LRU cache of pre-decoded bitmaps
 * so switching adjacent images completes in <16ms without Base64 IPC overhead.
 */
export function loadDecodedImage(
  filePath: string,
  mediaUrlOverride?: string
): Promise<HTMLImageElement> {
  const cached = decodedCache.get(filePath)
  if (cached) {
    touchLru(filePath, cached)
    return Promise.resolve(cached.image)
  }

  const inflight = inflightLoads.get(filePath)
  if (inflight) {
    return inflight.promise
  }

  const url = mediaUrlOverride || buildMediaUrl(filePath)
  let canceled = false
  let settled = false
  let imgRef: HTMLImageElement | null = null
  let rejectLoad: ((reason: Error) => void) | null = null

  const entry: InflightImageEntry = {
    promise: Promise.resolve(null as unknown as HTMLImageElement),
    cancel: () => {
      canceled = true
      if (imgRef) {
        imgRef.onload = null
        imgRef.onerror = null
        imgRef.src = ''
      }
      if (!settled && rejectLoad) {
        settled = true
        rejectLoad(new Error('圖片載入已取消'))
      }
    }
  }

  const loadPromise = new Promise<HTMLImageElement>((resolve, reject) => {
    rejectLoad = reject
    const img = new Image()
    imgRef = img
    img.decoding = 'async'
    img.onload = (): void => {
      const finalize = (): void => {
        if (settled) {
          return
        }
        settled = true
        if (canceled) {
          reject(new Error('圖片載入已取消'))
          return
        }
        touchLru(filePath, { image: img, url, estimatedBytes: estimateImageBytes(img) })
        resolve(img)
      }
      if (typeof img.decode === 'function') {
        img.decode().then(finalize, finalize)
      } else {
        finalize()
      }
    }
    img.onerror = (): void => {
      if (settled) {
        return
      }
      settled = true
      reject(new Error('圖片解碼失敗，檔案可能已損毀或格式不支援'))
    }
    img.src = url
  }).finally(() => {
    if (inflightLoads.get(filePath) === entry) {
      inflightLoads.delete(filePath)
    }
  })

  entry.promise = loadPromise
  inflightLoads.set(filePath, entry)
  return loadPromise
}

export function prefetchAdjacentImages(
  files: readonly { path: string }[],
  currentPath: string
): void {
  if (currentPath) {
    pinActiveImageInCache(currentPath)
  }
  if (typeof window === 'undefined' || files.length <= 1) {
    return
  }

  if (scheduledPrefetchHandle !== null) {
    if (typeof window.cancelIdleCallback === 'function') {
      window.cancelIdleCallback(scheduledPrefetchHandle)
    } else {
      window.clearTimeout(scheduledPrefetchHandle)
    }
    scheduledPrefetchHandle = null
  }

  // Skip speculative neighbor prefetching when the currently displayed image alone exceeds budget
  const activeEntry = decodedCache.get(currentPath)
  if (activeEntry && activeEntry.estimatedBytes >= MAX_CACHE_BYTES) {
    return
  }

  const currentIdx = files.findIndex((f) => f.path === currentPath)
  if (currentIdx === -1) {
    return
  }

  const neighborOffsets = [1, 2, -1]
  const targets: string[] = []
  for (const offset of neighborOffsets) {
    const idx = currentIdx + offset
    if (idx >= 0 && idx < files.length) {
      const candidate = files[idx].path
      if (candidate && !decodedCache.has(candidate) && !inflightLoads.has(candidate)) {
        targets.push(candidate)
      }
    }
  }

  if (targets.length === 0) {
    return
  }

  const runPrefetch = (): void => {
    scheduledPrefetchHandle = null
    for (const targetPath of targets) {
      void loadDecodedImage(targetPath).catch(() => {
        // Ignore speculative prefetch errors
      })
    }
  }

  if (typeof window.requestIdleCallback === 'function') {
    scheduledPrefetchHandle = window.requestIdleCallback(runPrefetch, { timeout: 250 })
  } else {
    scheduledPrefetchHandle = window.setTimeout(runPrefetch, 40)
  }
}

function cancelScheduledPrefetch(): void {
  if (scheduledPrefetchHandle !== null && typeof window !== 'undefined') {
    if (typeof window.cancelIdleCallback === 'function') {
      window.cancelIdleCallback(scheduledPrefetchHandle)
    } else {
      window.clearTimeout(scheduledPrefetchHandle)
    }
    scheduledPrefetchHandle = null
  }
}

export function evictImagesFromCache(paths: readonly string[]): void {
  if (paths.length === 0) {
    return
  }
  cancelScheduledPrefetch()
  for (const filePath of paths) {
    if (pinnedImagePath === filePath) {
      pinnedImagePath = null
    }
    const entry = decodedCache.get(filePath)
    if (entry) {
      totalEstimatedBytes = Math.max(0, totalEstimatedBytes - entry.estimatedBytes)
      decodedCache.delete(filePath)
      entry.image.src = ''
    }
    const inflight = inflightLoads.get(filePath)
    if (inflight) {
      inflight.cancel()
      inflightLoads.delete(filePath)
    }
  }
}

export function clearImagePrefetchCache(preservePath?: string): void {
  cancelScheduledPrefetch()
  pinnedImagePath = preservePath ?? null
  for (const [key, entry] of decodedCache.entries()) {
    if (preservePath && key === preservePath) {
      continue
    }
    totalEstimatedBytes = Math.max(0, totalEstimatedBytes - entry.estimatedBytes)
    entry.image.src = ''
    decodedCache.delete(key)
  }
  if (decodedCache.size === 0) {
    totalEstimatedBytes = 0
  }
  for (const [key, inflight] of inflightLoads.entries()) {
    if (preservePath && key === preservePath) {
      continue
    }
    inflight.cancel()
    inflightLoads.delete(key)
  }
}
