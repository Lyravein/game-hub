import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync, mkdirSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import { acquireFileLock, writeJsonAtomic } from '../scripts/lib/atomic-fs.js'
import { fetchWithRetry } from '../scripts/lib/http.js'
import { preserveOnOutage } from '../scripts/sync.js'
import { pruneVisionCache } from '../scripts/lib/vision-parser.js'
import { parseConveneHtml } from '../scripts/games/wuthering-waves.js'
import { parseNteVersion } from '../scripts/games/nte.js'
import { clearFeedStoreCache, getFeedStoreStats, loadFeeds, buildHealthSnapshot } from '../app/server/utils/feed-store.js'
import { createImageCache } from '../app/server/utils/img-cache.js'
import {
  fetchUpstreamImage,
  isAllowedImageUrl,
  normalizeRasterContentType,
  readBodyLimited
} from '../app/server/utils/img-proxy.js'

test('writeJsonAtomic writes valid JSON without leaving temp files', () => {
  const dir = mkdtempSync(join(tmpdir(), 'gh-atomic-'))
  try {
    const file = join(dir, 'nested', 'feed.json')
    writeJsonAtomic(file, { hello: 'world', count: 3 })
    assert.deepEqual(JSON.parse(readFileSync(file, 'utf8')), { hello: 'world', count: 3 })
    assert.deepEqual(readdirSync(join(dir, 'nested')), ['feed.json'])
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test('acquireFileLock blocks concurrent callers and reclaims dead/stale locks', () => {
  const dir = mkdtempSync(join(tmpdir(), 'gh-lock-'))
  try {
    const lockPath = join(dir, 'sync.lock')
    const first = acquireFileLock(lockPath)
    assert.equal(first.acquired, true)

    const second = acquireFileLock(lockPath)
    assert.equal(second.acquired, false)

    first.release()
    const third = acquireFileLock(lockPath)
    assert.equal(third.acquired, true)
    third.release()

    // Simulate a crashed process lock with an old timestamp and non-existent PID.
    writeFileSync(lockPath, JSON.stringify({ pid: 99999999, startedAt: Date.now() - 3600_000 }))
    const reclaimed = acquireFileLock(lockPath, { staleMs: 60_000 })
    assert.equal(reclaimed.acquired, true)
    reclaimed.release()
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test('fetchWithRetry retries 503/429 and does not retry 404', async () => {
  let calls = 0
  const okAfterRetry = await fetchWithRetry('https://example.test/api', {
    retries: 2,
    baseDelayMs: 1,
    sleep: async () => {},
    fetchImpl: async () => {
      calls++
      if (calls === 1) return { ok: false, status: 503, headers: new Headers() }
      if (calls === 2) return { ok: false, status: 429, headers: new Headers({ 'retry-after': '0' }) }
      return { ok: true, status: 200, json: async () => ({ ok: true }) }
    }
  })
  assert.equal(okAfterRetry.status, 200)
  assert.equal(calls, 3)

  let notFoundCalls = 0
  const res404 = await fetchWithRetry('https://example.test/missing', {
    retries: 2,
    baseDelayMs: 1,
    sleep: async () => {},
    fetchImpl: async () => {
      notFoundCalls++
      return { ok: false, status: 404, headers: new Headers() }
    }
  })
  assert.equal(res404.status, 404)
  assert.equal(notFoundCalls, 1)
})

test('preserveOnOutage keeps non-expired previous feed when live scrape comes back empty', () => {
  const now = Date.parse('2026-12-02T12:00:00.000Z')
  const prev = {
    gameId: 'zzz',
    gameName: 'Zenless Zone Zero',
    version: { current: '3.4' },
    banners: [
      { type: 'character', name: 'Active Banner', startsAt: '2026-12-01T00:00:00.000Z', endsAt: '2026-12-20T00:00:00.000Z' },
      { type: 'character', name: 'Expired Banner', startsAt: '2026-11-01T00:00:00.000Z', endsAt: '2026-11-30T00:00:00.000Z' }
    ],
    events: [],
    news: [],
    redeemCodes: [],
    syncedAt: '2026-12-02T06:00:00.000Z'
  }
  const emptyLive = {
    gameId: 'zzz',
    gameName: 'Zenless Zone Zero',
    version: {},
    banners: [],
    events: [],
    news: [],
    redeemCodes: [],
    syncedAt: '2026-12-02T12:00:00.000Z'
  }

  const guarded = preserveOnOutage(emptyLive, prev, now)
  assert.equal(guarded.preserved, true)
  assert.equal(guarded.feed.banners.length, 1)
  assert.equal(guarded.feed.banners[0].name, 'Active Banner')
  assert.equal(guarded.feed.version.current, '3.4')

  const healthyLive = { ...emptyLive, news: [{ title: 'Fresh', publishedAt: '2026-12-02T11:00:00.000Z' }] }
  const notGuarded = preserveOnOutage(healthyLive, prev, now)
  assert.equal(notGuarded.preserved, false)
  assert.equal(notGuarded.feed.news.length, 1)
})

test('pruneVisionCache drops obsolete v1 keys and expired entries while keeping fresh v2 entries', () => {
  const now = Date.parse('2026-12-02T12:00:00.000Z')
  const raw = {
    'v1:oldhash': { banners: [], events: [] },
    'v2:expired': { cachedAt: now - 60 * 86400_000, data: { banners: [], events: [] } },
    'v2:fresh': { cachedAt: now - 2 * 86400_000, data: { banners: [{ name: 'X' }], events: [] } }
  }
  const pruned = pruneVisionCache(raw, now)
  assert.equal('v1:oldhash' in pruned, false)
  assert.equal('v2:expired' in pruned, false)
  assert.equal('v2:fresh' in pruned, true)
})

test('WuWa parseConveneHtml avoids doubled weapon banner titles', () => {
  const html = `
    <p>[Voices on Azure Feathers] Featured Resonator Convene</p>
    <p>Duration: 2026-12-03 10:00 - 2026-12-21 11:59 (server time)</p>
    <p>5-Star Resonator: Yangyang: Xuanling, 4-Star Resonators: Danjin, Baizhi receive boosted drop rates.</p>
    <img src="https://hw-media-cdn-mingchao.kurogame.com/object/char.jpg" />
    <p>[Azure Oath] Featured Weapon Convene</p>
    <p>Duration: 2026-12-03 10:00 - 2026-12-21 11:59 (server time)</p>
    <p>5-Star Weapon: Azure Oath, 4-Star Weapons: Variation, Hollow Mirage receive boosted drop rates.</p>
    <img src="https://hw-media-cdn-mingchao.kurogame.com/object/weap.jpg" />
  `
  const banners = parseConveneHtml(html)
  assert.equal(banners.length, 2)
  assert.equal(banners[0].name, 'Voices on Azure Feathers: Yangyang: Xuanling')
  assert.equal(banners[1].name, 'Azure Oath')
})

test('parseNteVersion detects active version from flight stream', () => {
  const rec = '{"version":"1.5","phase":"Phase 2","name":"Exe","startDate":"2026-12-02T10:00:00+08:00","plannedEndDate":"2026-12-23T05:59:00+08:00"}'
  const html = `<script>self.__next_f.push([1,${JSON.stringify(rec)}])</script>`
  assert.deepEqual(parseNteVersion(html, Date.parse('2026-12-03T00:00:00Z')), { current: '1.5' })
})

test('feed-store caches by mtimeMs, invalidates on update, and supports game filter', () => {
  const dir = mkdtempSync(join(tmpdir(), 'gh-store-'))
  try {
    clearFeedStoreCache()
    const zzzDir = join(dir, 'zzz')
    mkdirSync(zzzDir, { recursive: true })
    const feedPath = join(zzzDir, 'feed.json')
    const baseFeed = {
      gameId: 'zzz',
      gameName: 'Zenless Zone Zero',
      version: { current: '3.4' },
      banners: [{ type: 'character', name: 'Alpha', startsAt: '2026-12-01T00:00:00.000Z', endsAt: '2026-12-20T00:00:00.000Z' }],
      events: [],
      news: [],
      syncedAt: '2026-12-02T09:00:00.000Z'
    }
    writeJsonAtomic(feedPath, baseFeed)

    const now = Date.parse('2026-12-02T10:00:00.000Z')
    const first = loadFeeds({ dataDir: dir, gameId: 'zzz', now })
    assert.equal(first.games.length, 1)
    assert.equal(first.games[0].banners[0].name, 'Alpha')
    assert.equal(getFeedStoreStats().misses, 1)
    assert.equal(getFeedStoreStats().hits, 0)

    const second = loadFeeds({ dataDir: dir, gameId: 'zzz', now })
    assert.equal(second.games[0].banners[0].name, 'Alpha')
    assert.equal(getFeedStoreStats().hits, 1)

    // Modify file with different size -> cache must immediately reload.
    writeJsonAtomic(feedPath, { ...baseFeed, banners: [{ ...baseFeed.banners[0], name: 'Beta Updated' }] })
    const third = loadFeeds({ dataDir: dir, gameId: 'zzz', now })
    assert.equal(third.games[0].banners[0].name, 'Beta Updated')
    assert.equal(getFeedStoreStats().misses, 2)

    const health = buildHealthSnapshot({ dataDir: dir, now })
    assert.equal(health.status, 'degraded') // other 4 games missing in temp dir
    assert.equal(health.games.find(g => g.id === 'zzz').stale, false)
  } finally {
    clearFeedStoreCache()
    rmSync(dir, { recursive: true, force: true })
  }
})

test('img-proxy enforces host, port, credential, MIME (no SVG), and streaming byte limits', async () => {
  assert.equal(isAllowedImageUrl(new URL('https://upload-os-bbs.hoyolab.com/a.png')), true)
  assert.equal(isAllowedImageUrl(new URL('http://upload-os-bbs.hoyolab.com/a.png')), false)
  assert.equal(isAllowedImageUrl(new URL('https://hoyolab.com:8443/a.png')), false)
  assert.equal(isAllowedImageUrl(new URL('https://user:pass@hoyolab.com/a.png')), false)
  assert.equal(isAllowedImageUrl(new URL('https://evil.example.com/a.png')), false)

  assert.equal(normalizeRasterContentType('image/png; charset=utf-8'), 'image/png')
  assert.equal(normalizeRasterContentType('image/jpg'), 'image/jpeg')
  assert.equal(normalizeRasterContentType('image/svg+xml'), null)
  assert.equal(normalizeRasterContentType('text/html'), null)

  // Streaming cap enforcement
  const makeStream = chunks => new ReadableStream({
    start(controller) {
      for (const c of chunks) controller.enqueue(c)
      controller.close()
    }
  })
  const okBuf = await readBodyLimited({ body: makeStream([new Uint8Array(4), new Uint8Array(4)]) }, 10)
  assert.equal(okBuf.byteLength, 8)
  const overBuf = await readBodyLimited({ body: makeStream([new Uint8Array(6), new Uint8Array(6)]) }, 10)
  assert.equal(overBuf, null)

  // Reject SVG upstream with 415
  await assert.rejects(
    () => fetchUpstreamImage(new URL('https://arknights.wiki.gg/icon.svg'), {
      fetchImpl: async () => ({
        ok: true,
        status: 200,
        headers: new Headers({ 'content-type': 'image/svg+xml' }),
        arrayBuffer: async () => new TextEncoder().encode('<svg/>').buffer
      })
    }),
    err => err.statusCode === 415
  )

  // Reject redirect to disallowed host with 403
  await assert.rejects(
    () => fetchUpstreamImage(new URL('https://arknights.wiki.gg/icon.png'), {
      fetchImpl: async () => ({
        ok: false,
        status: 302,
        headers: new Headers({ location: 'https://attacker.example/steal.png' })
      })
    }),
    err => err.statusCode === 403
  )
})

test('createImageCache handles LRU eviction and in-flight request coalescing', async () => {
  const cache = createImageCache({ maxBytes: 10, maxEntries: 2, ttlMs: 1000 })
  cache.set('a', { body: new Uint8Array(5), contentType: 'image/png', etag: 'W/"a"' }, 100)
  cache.set('b', { body: new Uint8Array(5), contentType: 'image/png', etag: 'W/"b"' }, 100)
  assert.ok(cache.get('a', 150)) // bumps 'a' ahead of 'b'
  cache.set('c', { body: new Uint8Array(5), contentType: 'image/png', etag: 'W/"c"' }, 200)
  assert.equal(cache.get('b', 250), null) // evicted oldest
  assert.ok(cache.get('a', 250))
  assert.ok(cache.get('c', 250))

  // Coalesce 5 concurrent fetches into 1 upstream call
  let loaderCalls = 0
  const results = await Promise.all(
    Array.from({ length: 5 }, () => cache.coalesce('k', async () => {
      loaderCalls++
      await new Promise(r => setTimeout(r, 10))
      return 'asset'
    }))
  )
  assert.equal(loaderCalls, 1)
  assert.deepEqual(results, ['asset', 'asset', 'asset', 'asset', 'asset'])
})

test('sync.post endpoint enforces token auth and validates game id', async () => {
  globalThis.defineEventHandler = handler => handler
  globalThis.createError = ({ statusCode, statusMessage }) => Object.assign(new Error(statusMessage), { statusCode })
  const prevToken = process.env.SYNC_API_TOKEN
  try {
    const { default: postSync } = await import('../app/server/api/sync.post.js')

    delete process.env.SYNC_API_TOKEN
    assert.throws(() => postSync({}), err => err.statusCode === 503)

    process.env.SYNC_API_TOKEN = 'super-secret-test-token'
    globalThis.getHeader = () => 'Bearer wrong-token'
    assert.throws(() => postSync({}), err => err.statusCode === 401)

    globalThis.getHeader = () => 'Bearer super-secret-test-token'
    globalThis.getQuery = () => ({ game: 'nonexistent' })
    assert.throws(() => postSync({}), err => err.statusCode === 400)
  } finally {
    if (prevToken === undefined) delete process.env.SYNC_API_TOKEN
    else process.env.SYNC_API_TOKEN = prevToken
  }
})
