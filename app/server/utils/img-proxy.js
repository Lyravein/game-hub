import { createHash } from 'node:crypto'

// Only hosts used by the game adapters are allowed (no open proxy).
export const ALLOWED_IMAGE_HOSTS = [
  'hoyolab.com',
  'hycdn.cn',
  'kurogame.com',
  'hg-cdn.com',
  'gryphline.com',
  'hypergryph.com',
  'yo-star.com',
  'perfectworld.com',
  'wiki.gg',
  'ntebuild.com',
  'prydwen.gg'
]

// Explicit raster MIME allowlist: blocks image/svg+xml to prevent same-origin XSS.
const ALLOWED_MIME_TYPES = new Set([
  'image/jpeg',
  'image/png',
  'image/webp',
  'image/gif',
  'image/avif'
])

export const UPSTREAM_TIMEOUT_MS = 10000
export const MAX_IMAGE_BYTES = 8 * 1024 * 1024
const MAX_REDIRECTS = 2

export function isAllowedImageUrl(url) {
  if (!(url instanceof URL)) return false
  if (url.protocol !== 'https:') return false
  if (url.username || url.password) return false
  if (url.port && url.port !== '443') return false
  const host = url.hostname.toLowerCase()
  return ALLOWED_IMAGE_HOSTS.some(h => host === h || host.endsWith(`.${h}`))
}

export function normalizeRasterContentType(rawHeader) {
  const mime = String(rawHeader || '').split(';')[0].trim().toLowerCase()
  const normalized = mime === 'image/jpg' ? 'image/jpeg' : mime
  return ALLOWED_MIME_TYPES.has(normalized) ? normalized : null
}

export function computeWeakEtag(data) {
  const hash = createHash('sha1').update(data).digest('base64url').slice(0, 16)
  return `W/"${hash}"`
}

export async function readBodyLimited(res, maxBytes = MAX_IMAGE_BYTES) {
  if (!res.body || typeof res.body.getReader !== 'function') {
    const buf = new Uint8Array(await res.arrayBuffer())
    return buf.byteLength > maxBytes ? null : buf
  }
  const reader = res.body.getReader()
  const chunks = []
  let total = 0
  while (true) {
    const { done, value } = await reader.read()
    if (done) break
    if (!value) continue
    total += value.byteLength
    if (total > maxBytes) {
      try { await reader.cancel() } catch {}
      return null
    }
    chunks.push(value)
  }
  const out = new Uint8Array(total)
  let offset = 0
  for (const chunk of chunks) {
    out.set(chunk, offset)
    offset += chunk.byteLength
  }
  return out
}

function makeProxyError(statusCode, statusMessage) {
  const err = new Error(statusMessage)
  err.statusCode = statusCode
  err.statusMessage = statusMessage
  return err
}

export async function fetchUpstreamImage(targetUrl, {
  fetchImpl = globalThis.fetch,
  timeoutMs = UPSTREAM_TIMEOUT_MS,
  maxBytes = MAX_IMAGE_BYTES
} = {}) {
  let current = targetUrl
  let res

  for (let hop = 0; hop <= MAX_REDIRECTS; hop++) {
    try {
      res = await fetchImpl(current, {
        redirect: 'manual',
        signal: AbortSignal.timeout(timeoutMs),
        headers: {
          'user-agent': 'game-hub/0.3',
          accept: 'image/avif,image/webp,image/png,image/jpeg,image/gif,*/*;q=0.5'
        }
      })
    } catch (err) {
      if (err?.name === 'TimeoutError' || err?.name === 'AbortError') {
        throw makeProxyError(504, 'upstream timeout')
      }
      throw makeProxyError(502, 'upstream fetch failed')
    }

    if (res.status >= 300 && res.status < 400) {
      if (hop === MAX_REDIRECTS) {
        throw makeProxyError(502, 'too many redirects')
      }
      const loc = res.headers?.get?.('location')
      if (!loc) throw makeProxyError(502, 'empty redirect')
      let nextUrl
      try {
        nextUrl = new URL(loc, current)
      } catch {
        throw makeProxyError(502, 'invalid redirect')
      }
      if (!isAllowedImageUrl(nextUrl)) {
        throw makeProxyError(403, 'redirect host not allowed')
      }
      current = nextUrl
      continue
    }
    break
  }

  if (!res?.ok) {
    throw makeProxyError(502, `upstream ${res?.status ?? 'error'}`)
  }

  const contentType = normalizeRasterContentType(res.headers?.get?.('content-type'))
  if (!contentType) {
    throw makeProxyError(415, 'unsupported image type')
  }

  const contentLength = Number(res.headers?.get?.('content-length') || 0)
  if (contentLength > maxBytes) {
    throw makeProxyError(413, 'image too large')
  }

  const body = await readBodyLimited(res, maxBytes)
  if (!body) {
    throw makeProxyError(413, 'image too large')
  }

  return {
    body,
    contentType,
    etag: computeWeakEtag(body)
  }
}
