import { existsSync, readFileSync, statSync } from 'node:fs'
import { join } from 'node:path'
import { validateFeed } from '../../shared/feed-schema.js'
import { dedupeBanners, dedupeEvents, dedupeNews } from '../../shared/feed-dedupe.js'
import GAMES from '../../../games.config.js'

const FIVE_DAYS_MS = 5 * 24 * 60 * 60 * 1000
const STALE_FEED_MS = 12 * 60 * 60 * 1000

// Per-file mtime cache so /api/feed avoids re-reading and re-parsing JSON on every request,
// while invalidating immediately the moment sync.js atomically replaces a feed file.
const fileCache = new Map()
const storeStats = { hits: 0, misses: 0 }

export function clearFeedStoreCache() {
  fileCache.clear()
  storeStats.hits = 0
  storeStats.misses = 0
}

export function getFeedStoreStats() {
  return { ...storeStats, cachedFiles: fileCache.size }
}

function readRawFeed(filePath, gameId) {
  if (!existsSync(filePath)) {
    fileCache.delete(filePath)
    return null
  }
  try {
    const st = statSync(filePath)
    const cached = fileCache.get(filePath)
    if (cached && cached.mtimeMs === st.mtimeMs && cached.size === st.size) {
      storeStats.hits++
      return cached.feed
    }
    storeStats.misses++
    const parsed = JSON.parse(readFileSync(filePath, 'utf8'))
    const v = validateFeed(parsed)
    if (!v.ok) {
      console.warn(`[api] invalid feed ${gameId}:`, v.errors.join(';'))
      return null
    }
    fileCache.set(filePath, { mtimeMs: st.mtimeMs, size: st.size, feed: parsed })
    return parsed
  } catch (e) {
    console.warn(`[api] unreadable feed ${gameId}:`, e.message)
    return null
  }
}

function projectLiveFeed(rawFeed, gameId, now) {
  const feed = structuredClone(rawFeed)

  if (Array.isArray(feed.banners)) {
    feed.banners = dedupeBanners(feed.banners.filter(b => Date.parse(b.endsAt) > now))
  }
  if (Array.isArray(feed.events)) {
    feed.events = dedupeEvents(feed.events.filter(e => !e.endsAt || Date.parse(e.endsAt) > now))
  }
  if (Array.isArray(feed.news)) {
    feed.news = dedupeNews(
      feed.news.filter(n => {
        const publishedAt = Date.parse(n.publishedAt)
        return !Number.isNaN(publishedAt) && now - publishedAt <= FIVE_DAYS_MS
      })
    )
  }
  if (Array.isArray(feed.redeemCodes)) {
    feed.redeemCodes = feed.redeemCodes.flatMap(code => {
      if (!Array.isArray(code?.windows) || code.windows.length === 0) return [code]
      const windows = code.windows.filter(window => {
        const expiresAt = Date.parse(window?.expiresAt)
        return Number.isNaN(expiresAt) || expiresAt > now
      })
      return windows.length > 0 ? [{ ...code, windows }] : []
    })
  }
  if (!feed.redeemSync) {
    feed.redeemSync = {
      mode: gameId === 'arknights-endfield' ? 'automatic' : 'manual-only',
      status: 'ok',
      lastSuccessAt: feed.syncedAt
    }
  }
  if (feed.version?.next?.startsAt && Date.parse(feed.version.next.startsAt) <= now) {
    if (feed.version.next.number && feed.version.next.number !== 'TBA') {
      feed.version.current = feed.version.next.number
    }
    feed.version.next = undefined
  }
  return feed
}

export function resolveDataDir(override) {
  return override || process.env.DATA_DIR || join(process.cwd(), 'data')
}

export function loadFeeds({ dataDir, gameId = null, now = Date.now() } = {}) {
  const dir = resolveDataDir(dataDir)
  const targetGames = gameId ? GAMES.filter(g => g.id === gameId) : GAMES
  const games = []

  for (const g of targetGames) {
    const raw = readRawFeed(join(dir, g.id, 'feed.json'), g.id)
    if (!raw) continue
    games.push(projectLiveFeed(raw, g.id, now))
  }

  games.sort((a, b) => GAMES.findIndex(x => x.id === a.gameId) - GAMES.findIndex(x => x.id === b.gameId))
  return {
    syncedAt: games.map(g => g.syncedAt).sort().at(-1) ?? null,
    games
  }
}

export function getOldestFeedAgeMs({ dataDir, now = Date.now() } = {}) {
  const dir = resolveDataDir(dataDir)
  let maxAge = 0
  for (const g of GAMES) {
    const raw = readRawFeed(join(dir, g.id, 'feed.json'), g.id)
    if (!raw?.syncedAt) return Infinity
    const ts = Date.parse(raw.syncedAt)
    if (Number.isNaN(ts)) return Infinity
    const age = Math.max(0, now - ts)
    if (age > maxAge) maxAge = age
  }
  return maxAge
}

export function readSyncStatusReport(dataDir) {
  const p = join(resolveDataDir(dataDir), '.cache', 'sync-status.json')
  if (!existsSync(p)) return null
  try {
    return JSON.parse(readFileSync(p, 'utf8'))
  } catch {
    return null
  }
}

export function buildHealthSnapshot({ dataDir, now = Date.now() } = {}) {
  const dir = resolveDataDir(dataDir)
  const { games } = loadFeeds({ dataDir: dir, now })
  const byId = new Map(games.map(g => [g.gameId, g]))
  const syncReport = readSyncStatusReport(dir)

  let degraded = false
  const gameSummaries = GAMES.map(g => {
    const feed = byId.get(g.id)
    const syncedMs = feed?.syncedAt ? Date.parse(feed.syncedAt) : NaN
    const ageMinutes = Number.isFinite(syncedMs) ? Math.round(Math.max(0, now - syncedMs) / 60000) : null
    const stale = !feed || ageMinutes === null || (now - syncedMs) > STALE_FEED_MS
    const lastReport = syncReport?.games?.[g.id] || null
    if (stale || lastReport?.status === 'failed' || lastReport?.status === 'degraded') {
      degraded = true
    }

    const ongoingBanners = (feed?.banners || []).filter(b => Date.parse(b.startsAt) <= now && Date.parse(b.endsAt) > now).length
    const upcomingBanners = (feed?.banners || []).filter(b => Date.parse(b.startsAt) > now).length
    const ongoingEvents = (feed?.events || []).filter(e => Date.parse(e.startsAt) <= now && Date.parse(e.endsAt) > now).length
    const upcomingEvents = (feed?.events || []).filter(e => Date.parse(e.startsAt) > now).length

    return {
      id: g.id,
      name: g.name,
      version: feed?.version?.current || null,
      syncedAt: feed?.syncedAt || null,
      ageMinutes,
      stale,
      lastSyncStatus: lastReport?.status || (feed ? 'ok' : 'missing'),
      counts: {
        banners: { ongoing: ongoingBanners, upcoming: upcomingBanners },
        events: { ongoing: ongoingEvents, upcoming: upcomingEvents },
        news: feed?.news?.length || 0,
        redeemCodes: feed?.redeemCodes?.length || 0
      }
    }
  })

  return {
    status: degraded ? 'degraded' : 'ok',
    now: new Date(now).toISOString(),
    feedCache: getFeedStoreStats(),
    lastSyncRun: syncReport ? {
      lastRunAt: syncReport.lastRunAt,
      durationMs: syncReport.durationMs,
      visionEnabled: Boolean(syncReport.visionEnabled)
    } : null,
    games: gameSummaries
  }
}
