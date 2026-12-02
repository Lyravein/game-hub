import { timingSafeEqual } from 'node:crypto'
import { ensureEnvLoaded, triggerBackgroundSync } from '../utils/sync-runner.js'
import GAMES from '../../../games.config.js'

const VALID_GAME_IDS = new Set(GAMES.map(g => g.id))

function safeTokenMatch(provided, expected) {
  if (!provided || !expected) return false
  const a = Buffer.from(String(provided), 'utf8')
  const b = Buffer.from(String(expected), 'utf8')
  if (a.length !== b.length) return false
  return timingSafeEqual(a, b)
}

function extractToken(event) {
  if (!event || typeof getHeader !== 'function') return ''
  const auth = String(getHeader(event, 'authorization') || '')
  if (auth.toLowerCase().startsWith('bearer ')) return auth.slice(7).trim()
  return String(getHeader(event, 'x-sync-token') || '').trim()
}

export default defineEventHandler((event) => {
  ensureEnvLoaded()
  const expectedToken = (process.env.SYNC_API_TOKEN || '').trim()
  if (!expectedToken) {
    throw createError({ statusCode: 503, statusMessage: 'manual sync endpoint disabled' })
  }

  const provided = extractToken(event)
  if (!safeTokenMatch(provided, expectedToken)) {
    throw createError({ statusCode: 401, statusMessage: 'unauthorized' })
  }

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

  const outcome = triggerBackgroundSync({ gameId, source: 'api' })
  if (!outcome.started) {
    const code = outcome.reason === 'already_running' ? 409 : 500
    throw createError({ statusCode: code, statusMessage: outcome.reason })
  }

  if (event && typeof setResponseStatus === 'function') {
    setResponseStatus(event, 202)
  }
  return {
    ok: true,
    accepted: true,
    game: gameId || 'all',
    syncRunner: outcome.state
  }
})
