import { buildHealthSnapshot } from '../utils/feed-store.js'
import { sharedImageCache } from '../utils/img-cache.js'
import { ensureEnvLoaded, getSyncRunnerState } from '../utils/sync-runner.js'

const startedAtMs = Date.now()

export default defineEventHandler((event) => {
  ensureEnvLoaded()
  const snapshot = buildHealthSnapshot()
  const autoSyncEnabled = process.env.NODE_ENV !== 'test' && process.env.DISABLE_AUTO_SYNC !== '1'
  const syncIntervalHours = Math.max(1, Number(process.env.SYNC_INTERVAL_HOURS || 6) || 6)

  if (event && typeof setHeader === 'function') {
    setHeader(event, 'cache-control', 'no-store')
  }

  return {
    ...snapshot,
    uptimeSec: Math.floor((Date.now() - startedAtMs) / 1000),
    features: {
      visionConfigured: Boolean(process.env.VISION_API_BASE && process.env.VISION_API_KEY && process.env.VISION_MODEL),
      manualSyncEndpointEnabled: Boolean(process.env.SYNC_API_TOKEN),
      autoSyncEnabled,
      syncIntervalHours
    },
    syncRunner: getSyncRunnerState(),
    imgProxyCache: sharedImageCache.stats()
  }
})
