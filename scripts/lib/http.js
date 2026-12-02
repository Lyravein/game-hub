const RETRYABLE_STATUSES = new Set([408, 425, 429, 500, 502, 503, 504])

function parseRetryAfterMs(headerVal) {
  if (!headerVal) return null
  const secs = Number(headerVal)
  if (Number.isFinite(secs) && secs >= 0) return Math.min(secs * 1000, 15000)
  const dateMs = Date.parse(headerVal)
  if (!Number.isNaN(dateMs)) return Math.min(Math.max(0, dateMs - Date.now()), 15000)
  return null
}

function defaultSleep(ms) {
  return new Promise(resolve => setTimeout(resolve, ms))
}

export async function fetchWithRetry(url, {
  timeoutMs = 20000,
  retries = 2,
  baseDelayMs = 450,
  headers = {},
  method = 'GET',
  body,
  fetchImpl = globalThis.fetch,
  sleep = defaultSleep
} = {}) {
  let lastErr = null
  const maxAttempts = Math.max(1, retries + 1)

  for (let attempt = 0; attempt < maxAttempts; attempt++) {
    try {
      const res = await fetchImpl(url, {
        method,
        headers,
        ...(body !== undefined ? { body } : {}),
        signal: AbortSignal.timeout(timeoutMs)
      })

      if (res.ok) return res

      const retryable = RETRYABLE_STATUSES.has(res.status)
      if (!retryable || attempt === maxAttempts - 1) {
        return res
      }

      // Consume/cancel body before retrying so sockets can be reused cleanly.
      try { await res.body?.cancel?.() } catch {}
      const retryAfter = parseRetryAfterMs(res.headers?.get?.('retry-after'))
      const jitter = Math.floor(Math.random() * 150)
      const waitMs = retryAfter ?? (baseDelayMs * (2 ** attempt) + jitter)
      await sleep(waitMs)
    } catch (err) {
      lastErr = err
      if (attempt === maxAttempts - 1) throw err
      const jitter = Math.floor(Math.random() * 150)
      await sleep(baseDelayMs * (2 ** attempt) + jitter)
    }
  }

  throw lastErr || new Error(`request failed: ${url}`)
}

export function createHttpClient({
  timeoutMs = 20000,
  retries = 2,
  userAgent = 'game-hub-sync/0.3',
  fetchImpl = globalThis.fetch
} = {}) {
  const baseHeaders = { 'user-agent': userAgent }

  async function fetchJson(url) {
    const res = await fetchWithRetry(url, { timeoutMs, retries, headers: baseHeaders, fetchImpl })
    if (!res.ok) throw new Error(`${res.status} ${url}`)
    return res.json()
  }

  async function fetchText(url) {
    const res = await fetchWithRetry(url, { timeoutMs, retries, headers: baseHeaders, fetchImpl })
    if (!res.ok) throw new Error(`${res.status} ${url}`)
    return res.text()
  }

  return { fetchJson, fetchText }
}
