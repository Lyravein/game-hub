import { readFileSync, existsSync } from 'node:fs'
import { join, dirname, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { validateFeed } from '../app/shared/feed-schema.js'
import { dedupeBanners, dedupeEvents, dedupeNews } from '../app/shared/feed-dedupe.js'
import GAMES from '../games.config.js'
import { extractCardFromImage } from './lib/vision-parser.js'
import { acquireFileLock, writeJsonAtomic } from './lib/atomic-fs.js'
import { createHttpClient } from './lib/http.js'

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..')
const ENV_FILE = join(ROOT, '.env')
if (existsSync(ENV_FILE)) {
  try { process.loadEnvFile(ENV_FILE) } catch {}
}
const DATA_DIR = process.env.DATA_DIR || join(ROOT, 'data')
const CACHE_DIR = join(DATA_DIR, '.cache')
const VISION_CACHE_PATH = join(CACHE_DIR, 'vision-cache.json')
const SYNC_STATUS_PATH = join(CACHE_DIR, 'sync-status.json')
const SYNC_LOCK_PATH = join(CACHE_DIR, 'sync.lock')
const FETCH_TIMEOUT_MS = 20000
const FIVE_DAYS_MS = 5 * 24 * 60 * 60 * 1000

const http = createHttpClient({ timeoutMs: FETCH_TIMEOUT_MS, retries: 2, userAgent: 'game-hub-sync/0.3' })
export const fetchJson = http.fetchJson
export const fetchText = http.fetchText

const normalizeRedeemCode = code => typeof code === 'string' ? code.trim().toUpperCase() : ''
const normalizeRedeemRegion = region => typeof region === 'string' ? region.trim().toLowerCase() : ''

export function mergeManual(feed, manual, now = Date.now()) {
  if (!manual || typeof manual !== 'object') return feed
  const out = structuredClone(feed)

  // Version: never let an expired manual schedule clobber a fresher live version.
  if (manual.version && typeof manual.version === 'object' && Object.keys(manual.version).length > 0) {
    const liveNext = Date.parse(out.version?.next?.startsAt)
    const manualNext = Date.parse(manual.version?.next?.startsAt)
    const liveHasFutureNext = !Number.isNaN(liveNext) && liveNext > now
    const manualHasFutureNext = !Number.isNaN(manualNext) && manualNext > now

    if (manualHasFutureNext && !liveHasFutureNext) {
      out.version = { ...(out.version || {}), ...structuredClone(manual.version) }
    } else if (!out.version || Object.keys(out.version).length === 0) {
      out.version = structuredClone(manual.version)
    } else {
      if (!out.version.current && manual.version.current) out.version.current = manual.version.current
      if (!out.version.image && manual.version.image) out.version.image = manual.version.image
    }
  }

  // Events: merge non-expired manual entries alongside live events instead of replacing them.
  if (Array.isArray(manual.events) && manual.events.length > 0) {
    const liveEvents = Array.isArray(out.events) ? out.events : []
    const activeManualEvents = manual.events.filter(ev => {
      const end = Date.parse(ev?.endsAt)
      return Number.isNaN(end) || end > now
    })
    out.events = dedupeEvents([...liveEvents, ...structuredClone(activeManualEvents)])
  }

  // News: only fallback to manual news if live news is empty.
  if (Array.isArray(manual.news) && manual.news.length > 0 && (!Array.isArray(out.news) || out.news.length === 0)) {
    out.news = dedupeNews(structuredClone(manual.news))
  }

  // Banners: merge and deduplicate so manual art enriches live banners without creating duplicates.
  if (Array.isArray(manual.banners) && manual.banners.length > 0) {
    const liveBanners = Array.isArray(out.banners) ? out.banners : []
    const activeManualBanners = manual.banners.filter(b => {
      const end = Date.parse(b?.endsAt)
      return Number.isNaN(end) || end > now
    })
    out.banners = dedupeBanners([...liveBanners, ...structuredClone(activeManualBanners)])
  }

  if (Array.isArray(manual.redeemCodes)) {
    out.redeemCodes = Array.isArray(out.redeemCodes) ? out.redeemCodes : []
    const byCode = new Map()
    out.redeemCodes.forEach((code, index) => byCode.set(normalizeRedeemCode(code?.code), index))

    for (const manualCode of manual.redeemCodes) {
      const key = normalizeRedeemCode(manualCode?.code)
      if (!byCode.has(key)) {
        out.redeemCodes.push(structuredClone(manualCode))
        byCode.set(key, out.redeemCodes.length - 1)
        continue
      }

      const index = byCode.get(key)
      const automaticCode = out.redeemCodes[index]
      const mergedCode = { ...automaticCode, ...structuredClone(manualCode) }
      if (Array.isArray(manualCode?.windows) && manualCode.windows.length > 0) {
        const byRegion = new Map()
        if (Array.isArray(automaticCode.windows)) {
          for (const window of automaticCode.windows) {
            byRegion.set(normalizeRedeemRegion(window?.region), window)
          }
        }
        for (const window of manualCode.windows) {
          byRegion.set(normalizeRedeemRegion(window?.region), window)
        }
        mergedCode.windows = [...byRegion.values()]
      } else if (Array.isArray(automaticCode.windows)) {
        mergedCode.windows = automaticCode.windows
      }
      out.redeemCodes[index] = mergedCode
    }
  }
  return out
}

export function pruneExpired(feed, now = Date.now()) {
  if (!feed || typeof feed !== 'object') return feed
  const out = structuredClone(feed)

  if (Array.isArray(out.banners)) {
    out.banners = dedupeBanners(
      out.banners.filter(b => {
        const e = Date.parse(b.endsAt)
        return Number.isNaN(e) || e > now
      })
    )
  }

  if (Array.isArray(out.events)) {
    out.events = dedupeEvents(
      out.events.filter(e => !e.endsAt || Date.parse(e.endsAt) > now)
    )
  }

  if (Array.isArray(out.redeemCodes)) {
    out.redeemCodes = out.redeemCodes.flatMap(code => {
      if (!Array.isArray(code?.windows) || code.windows.length === 0) return [code]
      const windows = code.windows.filter(window => {
        const expiresAt = Date.parse(window?.expiresAt)
        return Number.isNaN(expiresAt) || expiresAt > now
      })
      return windows.length > 0 ? [{ ...code, windows }] : []
    })
  }

  if (out.version?.next?.startsAt) {
    const nextStart = Date.parse(out.version.next.startsAt)
    if (!Number.isNaN(nextStart) && nextStart <= now) {
      if (out.version.next.number && out.version.next.number !== 'TBA') {
        out.version.current = out.version.next.number
      }
      out.version.next = undefined
    }
  }

  if (Array.isArray(out.news)) {
    out.news = dedupeNews(
      out.news
        .filter(n => {
          const publishedAt = Date.parse(n.publishedAt)
          return !Number.isNaN(publishedAt) && now - publishedAt <= FIVE_DAYS_MS
        })
        .sort((a, b) => Date.parse(b.publishedAt) - Date.parse(a.publishedAt))
    ).slice(0, 20)
  }

  return out
}

function feedContentCount(feed) {
  if (!feed || typeof feed !== 'object') return 0
  return (feed.banners?.length || 0) + (feed.events?.length || 0) + (feed.news?.length || 0)
}

// Last-known-good protection: if a live upstream fetch returns an empty shell due to an outage
// or rate-limit, keep the still-unexpired data from the previous valid feed instead of wiping
// the live dashboard blank.
export function preserveOnOutage(liveFeed, previousFeed, now = Date.now()) {
  if (!previousFeed || typeof previousFeed !== 'object') {
    return { feed: liveFeed, preserved: false }
  }
  const liveEmpty = feedContentCount(liveFeed) === 0
  if (!liveEmpty) return { feed: liveFeed, preserved: false }

  const prunedPrev = pruneExpired(previousFeed, now)
  if (feedContentCount(prunedPrev) === 0) {
    return { feed: liveFeed, preserved: false }
  }

  return {
    feed: {
      ...prunedPrev,
      gameId: liveFeed.gameId || prunedPrev.gameId,
      gameName: liveFeed.gameName || prunedPrev.gameName
    },
    preserved: true
  }
}

function loadJsonIfExists(filePath) {
  if (!existsSync(filePath)) return null
  try {
    return JSON.parse(readFileSync(filePath, 'utf8'))
  } catch {
    return null
  }
}

function loadManual(id) {
  return loadJsonIfExists(join(DATA_DIR, 'manual', `${id}.json`))
}

function loadPreviousFeed(id) {
  const prev = loadJsonIfExists(join(DATA_DIR, id, 'feed.json'))
  if (!prev) return null
  return validateFeed(prev).ok ? prev : null
}

function isVisionConfigured(env = process.env) {
  return Boolean(env.VISION_API_BASE && env.VISION_API_KEY && env.VISION_MODEL)
}

export async function syncOne(game) {
  const startedAt = Date.now()
  const mod = await import(`./games/${game.id}.js`)
  const rawLive = await mod.buildFeed({ fetchJson, fetchText, game })

  // Preserve last-known-good live data if upstream returned an empty shell during an outage.
  const prevFeed = loadPreviousFeed(game.id)
  const { feed: guardedLive, preserved } = preserveOnOutage(rawLive, prevFeed)
  let feed = mergeManual(guardedLive, loadManual(game.id))

  const visionStats = { checked: 0, cacheHits: 0, extracted: 0, errors: 0 }

  // Vision AI enrichment: prioritize up to 6 relevant news items with promo images.
  const VISION_PRIORITY = /event|banner|convene|signal search|headhunting|check-in|login|redeem|code|version|update|collab|rerun|rewards/i
  if (isVisionConfigured() && Array.isArray(feed.news)) {
    const withImages = feed.news.filter(item => item.image && typeof item.image === 'string' && item.image.startsWith('http'))
    const orderedNews = [
      ...withImages.filter(item => item.category === 'event' || VISION_PRIORITY.test(item.title || '')),
      ...withImages.filter(item => item.category !== 'event' && !VISION_PRIORITY.test(item.title || ''))
    ].slice(0, 6)

    for (const item of orderedNews) {
      visionStats.checked++
      try {
        const res = await extractCardFromImage({
          imageUrl: item.image,
          gameId: game.id,
          title: item.title,
          publishedAt: item.publishedAt,
          sourceUrl: item.url,
          requireExplicitDates: true,
          cachePath: VISION_CACHE_PATH
        })
        if (res.ok && res.data) {
          if (res.cached) visionStats.cacheHits++
          else visionStats.extracted++

          const isValidTs = ts => typeof ts === 'string' && !Number.isNaN(Date.parse(ts))
          if (Array.isArray(res.data.banners)) {
            for (const b of res.data.banners) {
              if (b && typeof b.name === 'string' && isValidTs(b.startsAt) && isValidTs(b.endsAt)) {
                feed.banners.push({ ...b, source: 'vision-extracted', image: item.image })
              }
            }
            feed.banners = dedupeBanners(feed.banners)
          }
          if (Array.isArray(res.data.events)) {
            for (const ev of res.data.events) {
              if (ev && typeof ev.name === 'string' && isValidTs(ev.startsAt) && isValidTs(ev.endsAt)) {
                feed.events.push({ ...ev, source: 'vision-extracted', image: item.image, url: ev.url || item.url || '' })
              }
            }
            feed.events = dedupeEvents(feed.events)
          }
          if (Array.isArray(res.data.redeemCodes) && res.data.redeemCodes.length) {
            feed.redeemCodes = Array.isArray(feed.redeemCodes) ? feed.redeemCodes : []
            const seenCodes = new Set(feed.redeemCodes.map(c => normalizeRedeemCode(c?.code)))
            for (const code of res.data.redeemCodes) {
              const key = normalizeRedeemCode(code?.code)
              if (key && !seenCodes.has(key)) {
                feed.redeemCodes.push(code)
                seenCodes.add(key)
              }
            }
          }
        } else if (!res.ok) {
          visionStats.errors++
        }
      } catch (e) {
        visionStats.errors++
        console.warn(`[sync] vision parse skipped for ${game.id}: ${e.message}`)
      }
    }
  }

  if (feed.redeemSync === undefined) {
    feed.redeemSync = {
      mode: game.id === 'arknights-endfield' ? 'automatic' : 'manual-only',
      status: 'ok',
      lastSuccessAt: feed.syncedAt
    }
  }
  feed = pruneExpired(feed)
  const v = validateFeed(feed)
  if (!v.ok) throw new Error('invalid feed: ' + v.errors.join('; '))

  const dest = join(DATA_DIR, game.id, 'feed.json')
  writeJsonAtomic(dest, feed)

  return {
    feed,
    meta: {
      status: preserved ? 'degraded' : 'ok',
      preservedFromCache: preserved,
      durationMs: Date.now() - startedAt,
      syncedAt: feed.syncedAt,
      counts: {
        banners: feed.banners.length,
        events: feed.events.length,
        news: feed.news.length,
        redeemCodes: feed.redeemCodes?.length || 0
      },
      vision: visionStats
    }
  }
}

function updateSyncStatusReport(perGameResults, totalDurationMs) {
  const prev = loadJsonIfExists(SYNC_STATUS_PATH) || {}
  const games = { ...(prev.games || {}) }
  for (const [id, info] of Object.entries(perGameResults)) {
    games[id] = info
  }
  const report = {
    lastRunAt: new Date().toISOString(),
    durationMs: totalDurationMs,
    visionEnabled: isVisionConfigured(),
    games
  }
  try {
    writeJsonAtomic(SYNC_STATUS_PATH, report)
  } catch (e) {
    console.warn(`[sync] failed to write sync-status.json: ${e.message}`)
  }
}

const isMain = process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)
if (isMain) {
  const args = process.argv.slice(2)
  const skipLock = args.includes('--no-lock')
  const only = args.find(a => !a.startsWith('-'))
  const targets = GAMES.filter(g => !only || g.id === only)

  if (targets.length === 0) {
    console.error(`[sync] unknown game id: ${only}`)
    process.exit(1)
  }

  const lock = skipLock ? { acquired: true, release() {} } : acquireFileLock(SYNC_LOCK_PATH)
  if (!lock.acquired) {
    console.log(`[sync] skipped: another sync process is active (pid=${lock.holder?.pid ?? 'unknown'})`)
    process.exit(0)
  }

  const runStart = Date.now()
  const reportGames = {}
  let hadFailure = false

  try {
    const settled = await Promise.allSettled(
      targets.map(async game => {
        const res = await syncOne(game)
        return { game, res }
      })
    )

    for (let i = 0; i < settled.length; i++) {
      const game = targets[i]
      const outcome = settled[i]
      if (outcome.status === 'fulfilled') {
        const { feed, meta } = outcome.value.res
        reportGames[game.id] = meta
        const flag = meta.preservedFromCache ? ' [preserved-cache]' : ''
        console.log(
          `[sync] ${game.id}: ${meta.status}${flag} (${feed.banners.length} banners, ${feed.events.length} events, ${feed.news.length} news) in ${meta.durationMs}ms`
        )
      } else {
        hadFailure = true
        const msg = outcome.reason?.message || String(outcome.reason)
        reportGames[game.id] = {
          status: 'failed',
          error: msg,
          at: new Date().toISOString()
        }
        console.error(`[sync] ${game.id}: FAILED ${msg}`)
      }
    }

    const totalMs = Date.now() - runStart
    updateSyncStatusReport(reportGames, totalMs)
    console.log(`[sync] finished ${targets.length} game(s) in ${totalMs}ms`)
  } finally {
    lock.release()
  }

  if (hadFailure) process.exitCode = 1
}
