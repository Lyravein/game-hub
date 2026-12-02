// Bounded LRU cache with in-flight request coalescing for the /api/img CDN proxy.
export function createImageCache({
  maxBytes = 64 * 1024 * 1024,
  maxEntries = 120,
  ttlMs = 6 * 60 * 60 * 1000
} = {}) {
  const entries = new Map()
  const inFlight = new Map()
  let totalBytes = 0
  let hits = 0
  let misses = 0

  function evictOne(key) {
    const existing = entries.get(key)
    if (!existing) return
    totalBytes -= existing.body.byteLength
    entries.delete(key)
  }

  function get(key, now = Date.now()) {
    const hit = entries.get(key)
    if (!hit) {
      misses++
      return null
    }
    if (now - hit.cachedAt > ttlMs) {
      evictOne(key)
      misses++
      return null
    }
    // Refresh LRU recency.
    entries.delete(key)
    entries.set(key, hit)
    hits++
    return hit
  }

  function set(key, value, now = Date.now()) {
    const size = value?.body?.byteLength || 0
    if (size === 0 || size > maxBytes) return

    if (entries.has(key)) evictOne(key)

    while ((totalBytes + size > maxBytes || entries.size >= maxEntries) && entries.size > 0) {
      const oldestKey = entries.keys().next().value
      evictOne(oldestKey)
    }

    entries.set(key, { ...value, cachedAt: now })
    totalBytes += size
  }

  async function coalesce(key, loader) {
    if (inFlight.has(key)) return inFlight.get(key)
    const promise = Promise.resolve().then(loader).finally(() => {
      inFlight.delete(key)
    })
    inFlight.set(key, promise)
    return promise
  }

  function stats() {
    return {
      entries: entries.size,
      bytes: totalBytes,
      maxBytes,
      hits,
      misses,
      inFlight: inFlight.size
    }
  }

  function clear() {
    entries.clear()
    inFlight.clear()
    totalBytes = 0
    hits = 0
    misses = 0
  }

  return { get, set, coalesce, stats, clear }
}

export const sharedImageCache = createImageCache()
