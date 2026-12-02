import { loadFeeds } from '../utils/feed-store.js'
import { computeWeakEtag } from '../utils/img-proxy.js'
import GAMES from '../../../games.config.js'

const VALID_GAME_IDS = new Set(GAMES.map(g => g.id))

export default defineEventHandler((event) => {
  let gameId = null
  if (event && typeof getQuery === 'function') {
    const q = getQuery(event)
    if (q?.game) {
      const requested = String(q.game).trim().toLowerCase()
      if (!VALID_GAME_IDS.has(requested)) {
        throw createError({ statusCode: 400, statusMessage: 'unknown game id' })
      }
      gameId = requested
    }
  }

  const payload = loadFeeds({ gameId })

  if (event && typeof setHeader === 'function') {
    const etag = computeWeakEtag(JSON.stringify(payload))
    setHeader(event, 'cache-control', 'public, max-age=30, stale-while-revalidate=120')
    setHeader(event, 'etag', etag)
    if (typeof getHeader === 'function' && getHeader(event, 'if-none-match') === etag) {
      setResponseStatus(event, 304)
      return ''
    }
  }

  return payload
})
