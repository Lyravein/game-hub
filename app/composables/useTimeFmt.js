let timerCount = 0
let sharedTimer = null

export function useNow (intervalMs = 30000) {
  const now = useState('now', () => Date.now())
  if (import.meta.client) {
    onMounted(() => {
      timerCount += 1
      if (!sharedTimer) {
        sharedTimer = setInterval(() => {
          now.value = Date.now()
        }, intervalMs)
      }
    })
    onUnmounted(() => {
      timerCount = Math.max(0, timerCount - 1)
      if (timerCount === 0 && sharedTimer) {
        clearInterval(sharedTimer)
        sharedTimer = null
      }
    })
  }
  return now
}

// Explicit Asia/Jakarta (WIB) timezone guarantees identical SSR and client output (zero hydration mismatch).
const DATE_FMT = new Intl.DateTimeFormat('en-US', {
  month: 'short',
  day: 'numeric',
  year: 'numeric',
  timeZone: 'Asia/Jakarta'
})

export function fmtDate (d) {
  const date = new Date(d)
  if (Number.isNaN(date.getTime())) return 'TBA'
  return DATE_FMT.format(date)
}

export function formatShortDuration (ms) {
  if (!Number.isFinite(ms) || ms <= 0) return 'now'
  const d = Math.floor(ms / 86400e3)
  const h = Math.floor((ms % 86400e3) / 3600e3)
  const m = Math.floor((ms % 3600e3) / 60e3)
  if (d > 0) return `${d}d ${h}h`
  if (h > 0) return `${h}h ${m}m`
  return `${Math.max(1, m)}m`
}

// Deterministic server reset schedules (Asia/Global):
// UTC+8 04:00 = 20:00 UTC (03:00 WIB), weekly Monday 04:00 UTC+8 = Sunday 20:00 UTC (day 0).
// Arknights EN UTC-7 04:00 = 11:00 UTC (18:00 WIB), weekly Monday 11:00 UTC (day 1).
const RESET_RULES = {
  zzz: { utcHour: 20, weeklyUtcDay: 0, label: '03:00 WIB' },
  'arknights-endfield': { utcHour: 20, weeklyUtcDay: 0, label: '03:00 WIB' },
  'wuthering-waves': { utcHour: 20, weeklyUtcDay: 0, label: '03:00 WIB' },
  nte: { utcHour: 20, weeklyUtcDay: 0, label: '03:00 WIB' },
  arknights: { utcHour: 11, weeklyUtcDay: 1, label: '18:00 WIB' }
}

export function getResetInfo (gameId, nowMs) {
  const rule = RESET_RULES[gameId] || RESET_RULES.zzz
  const d = new Date(nowMs)

  // Next daily reset in UTC
  const nextDaily = Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate(), rule.utcHour, 0, 0)
  const dailyTarget = nextDaily > nowMs ? nextDaily : nextDaily + 86400e3

  // Next weekly reset in UTC
  const todayUtcDay = d.getUTCDay()
  let daysUntil = (rule.weeklyUtcDay - todayUtcDay + 7) % 7
  let weeklyTarget = Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate() + daysUntil, rule.utcHour, 0, 0)
  if (weeklyTarget <= nowMs) {
    weeklyTarget += 7 * 86400e3
  }

  return {
    dailyIn: formatShortDuration(dailyTarget - nowMs),
    weeklyIn: formatShortDuration(weeklyTarget - nowMs),
    label: rule.label
  }
}

export function useCountdown (nowRef) {
  const now = nowRef || useNow()
  return (endsAt) => {
    const ms = new Date(endsAt) - now.value
    if (Number.isNaN(ms) || ms <= 0) return 'ended'
    return `${formatShortDuration(ms)} left`
  }
}
