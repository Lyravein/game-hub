import { getOldestFeedAgeMs } from '../utils/feed-store.js'
import { ensureEnvLoaded, stopBackgroundSync, triggerBackgroundSync } from '../utils/sync-runner.js'

// Built-in background auto-sync so the Nitro server stays fresh even when
// no external systemd timer or cron is configured.
export default defineNitroPlugin((nitroApp) => {
  ensureEnvLoaded()
  if (process.env.NODE_ENV === 'test' || process.env.DISABLE_AUTO_SYNC === '1') return

  const intervalHours = Math.max(1, Number(process.env.SYNC_INTERVAL_HOURS || 6) || 6)
  const intervalMs = intervalHours * 60 * 60 * 1000

  // Recover quickly on cold start if any game feed is missing or stale.
  let bootTimer = null
  const oldestAge = getOldestFeedAgeMs()
  if (oldestAge >= intervalMs) {
    bootTimer = setTimeout(() => {
      triggerBackgroundSync({ source: 'startup-stale' })
    }, 5000)
    if (typeof bootTimer.unref === 'function') bootTimer.unref()
  }

  const intervalTimer = setInterval(() => {
    triggerBackgroundSync({ source: 'interval' })
  }, intervalMs)
  if (typeof intervalTimer.unref === 'function') intervalTimer.unref()

  if (nitroApp?.hooks?.hook) {
    nitroApp.hooks.hook('close', () => {
      if (bootTimer) clearTimeout(bootTimer)
      clearInterval(intervalTimer)
      stopBackgroundSync()
    })
  }
})
