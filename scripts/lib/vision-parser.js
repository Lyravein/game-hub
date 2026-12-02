import { createHash } from 'node:crypto'
import { readFileSync, existsSync } from 'node:fs'
import { writeJsonAtomic } from './atomic-fs.js'

const CACHE_VERSION = 'v2'
const VISION_TIMEOUT_MS = 45000
const IMG_TIMEOUT_MS = 12000
const MAX_IMAGE_BYTES = 6 * 1024 * 1024
const CACHE_TTL_MS = 45 * 24 * 60 * 60 * 1000
const MAX_CACHE_ENTRIES = 200
const RETRYABLE_VISION_STATUSES = new Set([408, 429, 500, 502, 503, 504])

// Serialize cache file updates per path so concurrent game syncs never race on disk.
const cacheLocks = new Map()

function withCacheLock(cachePath, fn) {
  if (!cachePath) return fn()
  const prev = cacheLocks.get(cachePath) || Promise.resolve()
  const next = prev.then(fn, fn)
  cacheLocks.set(cachePath, next.catch(() => {}))
  return next
}

export function computeImageHash(url) {
  return createHash('sha256').update(String(url || '').trim()).digest('hex')
}

export function loadVisionCache(cachePath) {
  if (!cachePath || !existsSync(cachePath)) return {}
  try {
    const parsed = JSON.parse(readFileSync(cachePath, 'utf8'))
    return parsed && typeof parsed === 'object' && !Array.isArray(parsed) ? parsed : {}
  } catch {
    return {}
  }
}

export function pruneVisionCache(cache, now = Date.now()) {
  if (!cache || typeof cache !== 'object') return {}
  const entries = []
  for (const [key, val] of Object.entries(cache)) {
    // Keep current version keys and plain legacy keys created by external/test callers.
    if (key.startsWith('v1:')) continue
    const isWrapped = val && typeof val === 'object' && 'data' in val && 'cachedAt' in val
    const cachedAt = isWrapped ? Number(val.cachedAt) : now
    if (Number.isFinite(cachedAt) && now - cachedAt > CACHE_TTL_MS) continue
    entries.push([key, val, Number.isFinite(cachedAt) ? cachedAt : now])
  }
  entries.sort((a, b) => b[2] - a[2])
  const out = {}
  for (const [key, val] of entries.slice(0, MAX_CACHE_ENTRIES)) {
    out[key] = val
  }
  return out
}

export function saveVisionCache(cachePath, cache) {
  if (!cachePath) return
  writeJsonAtomic(cachePath, pruneVisionCache(cache))
}

function unwrapCacheEntry(entry) {
  if (!entry || typeof entry !== 'object') return null
  if ('data' in entry && entry.data && typeof entry.data === 'object') return entry.data
  return entry
}

// Correct past-year hallucinations when a poster omits the year (e.g. "11/25 - 12/16").
export function normalizeVisionDate(isoStr, referenceDate = new Date()) {
  if (typeof isoStr !== 'string' || !isoStr.trim()) return null
  const parsed = Date.parse(isoStr)
  if (Number.isNaN(parsed)) return null

  const d = new Date(parsed)
  const ref = referenceDate instanceof Date ? referenceDate : new Date(referenceDate)
  const refYear = ref.getUTCFullYear()

  // If the model guessed an older training year (>180 days before reference), align year to reference.
  const diffDays = (ref.getTime() - d.getTime()) / 86400000
  if (diffDays > 180 && d.getUTCFullYear() < refYear) {
    d.setUTCFullYear(refYear)
    // Handle Dec -> Jan rollover across year boundary.
    if (d.getTime() < ref.getTime() - 180 * 86400000) {
      d.setUTCFullYear(refYear + 1)
    }
  }
  return d.toISOString()
}

async function resolveImageDataUrl(imageUrl, fetchImpl) {
  // Only download & base64-encode when running against real fetch (keeps mocked unit tests pure).
  if (fetchImpl !== globalThis.fetch) return imageUrl
  try {
    const res = await fetchImpl(imageUrl, {
      signal: AbortSignal.timeout(IMG_TIMEOUT_MS),
      headers: { 'user-agent': 'game-hub-sync/0.3' }
    })
    if (!res.ok) return imageUrl
    const contentType = (res.headers.get('content-type') || '').split(';')[0].trim().toLowerCase()
    if (!contentType.startsWith('image/') || contentType === 'image/svg+xml') return imageUrl
    const buf = Buffer.from(await res.arrayBuffer())
    if (buf.length === 0 || buf.length > MAX_IMAGE_BYTES) return imageUrl
    return `data:${contentType};base64,${buf.toString('base64')}`
  } catch {
    return imageUrl
  }
}

function stripReasoning(content) {
  return String(content || '')
    .replace(/<think>[\s\S]*?<\/think>/gi, '')
    .replace(/```json\s*/gi, '')
    .replace(/```/g, '')
    .trim()
}

function sleep(ms) {
  return new Promise(resolve => setTimeout(resolve, ms))
}

async function callVisionModel({ apiBase, apiKey, model, prompt, imagePayload, fetchImpl }) {
  const endpoint = apiBase.replace(/\/+$/, '') + '/chat/completions'
  const body = JSON.stringify({
    model,
    messages: [
      {
        role: 'user',
        content: [
          { type: 'text', text: prompt },
          { type: 'image_url', image_url: { url: imagePayload } }
        ]
      }
    ],
    temperature: 0.1
  })

  let res
  for (let attempt = 0; attempt < 2; attempt++) {
    res = await fetchImpl(endpoint, {
      method: 'POST',
      signal: AbortSignal.timeout(VISION_TIMEOUT_MS),
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${apiKey}`
      },
      body
    })
    if (res.ok || !RETRYABLE_VISION_STATUSES.has(res.status) || attempt === 1) break
    try { await res.body?.cancel?.() } catch {}
    await sleep(700)
  }

  if (!res.ok) {
    throw new Error(`http_${res.status}`)
  }

  const raw = typeof res.text === 'function' ? await res.text() : await res.json()
  const cleanStream = typeof raw === 'string'
    ? raw.replace(/data:\s*\[DONE\][\s\S]*$/, '').trim()
    : JSON.stringify(raw)
  const payload = JSON.parse(cleanStream)
  const content = stripReasoning(payload?.choices?.[0]?.message?.content || '')
  const match = content.match(/\{[\s\S]*\}/)
  if (!match) throw new Error('no_json_object')
  return JSON.parse(match[0])
}

export async function extractCardFromImage({
  imageUrl,
  gameId,
  title = '',
  publishedAt = null,
  sourceUrl = '',
  requireExplicitDates = false,
  env = process.env,
  fetchImpl = globalThis.fetch,
  cachePath
}) {
  if (!imageUrl) return { ok: false, reason: 'missing_image_url' }

  const apiBase = env.VISION_API_BASE
  const apiKey = env.VISION_API_KEY
  const model = env.VISION_MODEL

  if (!apiBase || !apiKey || !model) {
    return { ok: false, reason: 'unconfigured' }
  }

  const rawHash = computeImageHash(imageUrl)
  const cacheKey = `${CACHE_VERSION}:${rawHash}`
  if (cachePath) {
    const cache = loadVisionCache(cachePath)
    const cached = unwrapCacheEntry(cache[cacheKey])
    if (cached) {
      return { ok: true, cached: true, hash: rawHash, data: cached }
    }
  }

  const refDate = publishedAt && !Number.isNaN(Date.parse(publishedAt))
    ? new Date(publishedAt)
    : new Date()
  const todayStr = new Date().toISOString().slice(0, 10)
  const contextLine = [
    `Today's date is ${todayStr} (year ${new Date().getUTCFullYear()}).`,
    title ? `Announcement title: "${title}".` : '',
    publishedAt ? `Announcement published at: ${publishedAt}.` : ''
  ].filter(Boolean).join(' ')

  const prompt = `Analyze this official game announcement image for "${gameId || 'gacha'}".
${contextLine}
If the image shows a character/weapon gacha banner, a timed in-game event, or a livestream/promo redeem code, extract it.
Use the current year (${refDate.getUTCFullYear()}) when the poster only shows month/day without a year.
If the image is NOT a banner, timed event, or redeem code (for example a character trailer, fanart, maintenance notice, or survey), return empty arrays.
Return ONLY a valid JSON object matching this exact schema:
{
  "banners": [
    {
      "type": "character" | "weapon",
      "name": "banner title",
      "featured": ["featured character or weapon name"],
      "startsAt": "ISO-8601 UTC date string or null",
      "endsAt": "ISO-8601 UTC date string or null"
    }
  ],
  "events": [
    {
      "name": "event title",
      "startsAt": "ISO-8601 UTC date string or null",
      "endsAt": "ISO-8601 UTC date string or null",
      "rewards": ["reward name and quantity"]
    }
  ],
  "redeemCodes": [
    {
      "code": "UPPERCASE_CODE",
      "rewards": ["reward name and quantity"],
      "expiresAt": "ISO-8601 UTC date string or null"
    }
  ]
}
No markdown fences, no commentary.`

  const attempts = [
    { apiBase, apiKey, model }
  ]
  if (env.VISION_FALLBACK_MODEL || env.VISION_FALLBACK_API_BASE) {
    attempts.push({
      apiBase: env.VISION_FALLBACK_API_BASE || apiBase,
      apiKey: env.VISION_FALLBACK_API_KEY || apiKey,
      model: env.VISION_FALLBACK_MODEL || model
    })
  }

  const imagePayload = await resolveImageDataUrl(imageUrl, fetchImpl)
  let parsed = null
  let lastErr = null

  for (const cfg of attempts) {
    try {
      parsed = await callVisionModel({ ...cfg, prompt, imagePayload, fetchImpl })
      break
    } catch (err) {
      lastErr = err
    }
  }

  if (!parsed) {
    return { ok: false, reason: lastErr?.message || 'parse_failure' }
  }

  const fallbackStart = refDate.toISOString()
  const fallbackEnd = new Date(refDate.getTime() + 14 * 86400000).toISOString()

  const cleanBanners = (Array.isArray(parsed?.banners) ? parsed.banners : [])
    .filter(b => b && typeof b.name === 'string' && b.name.trim() && (b.type === 'character' || b.type === 'weapon'))
    .map(b => {
      const startsAt = normalizeVisionDate(b.startsAt, refDate)
      const endsAt = normalizeVisionDate(b.endsAt, refDate)
      if (requireExplicitDates && !endsAt) return null
      return {
        type: b.type,
        name: b.name.trim(),
        featured: Array.isArray(b.featured) ? b.featured.filter(f => typeof f === 'string' && f.trim()) : [],
        startsAt: startsAt || fallbackStart,
        endsAt: endsAt || fallbackEnd
      }
    })
    .filter(Boolean)

  const cleanEvents = (Array.isArray(parsed?.events) ? parsed.events : [])
    .filter(e => e && typeof e.name === 'string' && e.name.trim())
    .map(e => {
      const startsAt = normalizeVisionDate(e.startsAt, refDate)
      const endsAt = normalizeVisionDate(e.endsAt, refDate)
      if (requireExplicitDates && !endsAt) return null
      return {
        name: e.name.trim(),
        startsAt: startsAt || fallbackStart,
        endsAt: endsAt || fallbackEnd,
        rewards: Array.isArray(e.rewards) ? e.rewards.filter(r => typeof r === 'string' && r.trim()).slice(0, 6) : [],
        ...(sourceUrl ? { url: sourceUrl } : {})
      }
    })
    .filter(Boolean)

  const cleanCodes = (Array.isArray(parsed?.redeemCodes) ? parsed.redeemCodes : [])
    .filter(c => c && typeof c.code === 'string' && /^[A-Z0-9_-]{4,24}$/.test(c.code.trim().toUpperCase()))
    .map(c => {
      const expiresAt = normalizeVisionDate(c.expiresAt, refDate)
      return {
        code: c.code.trim().toUpperCase(),
        rewards: Array.isArray(c.rewards) ? c.rewards.filter(r => typeof r === 'string' && r.trim()).slice(0, 6) : [],
        source: { name: 'Official Promo (AI Radar)', url: sourceUrl || imageUrl },
        verifiedAt: refDate.toISOString(),
        ...(expiresAt ? { windows: [{ region: 'Global', startsAt: fallbackStart, expiresAt }] } : {})
      }
    })

  const resultData = {
    banners: cleanBanners,
    events: cleanEvents,
    redeemCodes: cleanCodes
  }

  if (cachePath) {
    await withCacheLock(cachePath, () => {
      const latest = loadVisionCache(cachePath)
      latest[cacheKey] = { cachedAt: Date.now(), data: resultData }
      saveVisionCache(cachePath, latest)
    })
  }

  return { ok: true, cached: false, hash: rawHash, data: resultData }
}
