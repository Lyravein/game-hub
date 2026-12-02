<script setup>
import GAMES from '../../games.config.js'

const TABS = [
  { id: 'overview', name: 'Ending Soon' },
  ...GAMES
]
const VALID_TAB_IDS = new Set(TABS.map(t => t.id))
const CHECKED_STORAGE_KEY = 'game-hub:checked'
const TAB_STORAGE_KEY = 'game-hub:tab'
const ENDING_SOON_MS = 72 * 3600 * 1000

const route = useRoute()
const { data, error, refresh } = await useFetch('/api/feed')

const queryGame = typeof route.query.game === 'string' && VALID_TAB_IDS.has(route.query.game)
  ? route.query.game
  : null

const active = useState('active-game', () => queryGame || 'overview')
const isOverview = computed(() => active.value === 'overview')
const feed = computed(() => data.value?.games?.find(g => g.gameId === active.value))
const activeGame = computed(() => GAMES.find(g => g.id === active.value) || GAMES[0])
const now = useNow()
const countdown = useCountdown(now)

const menuOpen = ref(false)
const menuToggleRef = ref(null)
const tabRefs = ref([])
const checkedItems = ref([])

function selectTab (id) {
  if (!VALID_TAB_IDS.has(id)) return
  active.value = id
  if (import.meta.client) {
    try { localStorage.setItem(TAB_STORAGE_KEY, id) } catch {}
    const url = new URL(window.location.href)
    if (id === 'overview') url.searchParams.delete('game')
    else url.searchParams.set('game', id)
    window.history.replaceState(null, '', url.toString())
  }
}

function isChecked (key) {
  return checkedItems.value.includes(key)
}

function toggleChecked (key) {
  const next = isChecked(key)
    ? checkedItems.value.filter(k => k !== key)
    : [...checkedItems.value, key]
  checkedItems.value = next
  if (import.meta.client) {
    try { localStorage.setItem(CHECKED_STORAGE_KEY, JSON.stringify(next)) } catch {}
  }
}

function closeMenu (restoreFocus = false) {
  menuOpen.value = false
  if (restoreFocus) {
    nextTick(() => menuToggleRef.value?.focus())
  }
}

function onKeydown (event) {
  if (event.key === 'Escape' && menuOpen.value) {
    closeMenu(true)
  }
}

if (import.meta.client) {
  onMounted(() => {
    document.addEventListener('keydown', onKeydown)
    try {
      const savedChecked = JSON.parse(localStorage.getItem(CHECKED_STORAGE_KEY) || '[]')
      if (Array.isArray(savedChecked)) checkedItems.value = savedChecked.filter(x => typeof x === 'string')
      if (!queryGame) {
        const savedTab = localStorage.getItem(TAB_STORAGE_KEY)
        if (savedTab && VALID_TAB_IDS.has(savedTab)) {
          active.value = savedTab
        }
      }
    } catch {}
  })
  onUnmounted(() => document.removeEventListener('keydown', onKeydown))
}

function onTabKeydown (event, index) {
  const len = TABS.length
  let nextIndex = null
  if (event.key === 'ArrowRight') nextIndex = (index + 1) % len
  else if (event.key === 'ArrowLeft') nextIndex = (index - 1 + len) % len
  else if (event.key === 'Home') nextIndex = 0
  else if (event.key === 'End') nextIndex = len - 1
  if (nextIndex === null) return
  event.preventDefault()
  selectTab(TABS[nextIndex].id)
  nextTick(() => tabRefs.value[nextIndex]?.focus())
}

function gameActiveCount (gameId) {
  const g = data.value?.games?.find(item => item.gameId === gameId)
  if (!g) return 0
  const t = now.value
  const banners = (g.banners || []).filter(b => Date.parse(b.startsAt) <= t && Date.parse(b.endsAt) > t).length
  const events = (g.events || []).filter(e => Date.parse(e.startsAt) <= t && Date.parse(e.endsAt) > t).length
  return banners + events
}

/* Cross-game Overview computations */
const allActiveDeadlines = computed(() => {
  const games = data.value?.games || []
  const t = now.value
  const rows = []
  for (const g of games) {
    for (const b of g.banners || []) {
      const s = Date.parse(b.startsAt)
      const e = Date.parse(b.endsAt)
      if (s <= t && e > t) {
        rows.push({
          key: `b-${g.gameId}-${b.name}-${b.startsAt}`,
          gameId: g.gameId,
          gameName: g.gameName,
          kind: b.type === 'weapon' ? 'Weapon Banner' : 'Character Banner',
          name: b.name,
          endsAt: b.endsAt,
          remainingMs: e - t
        })
      }
    }
    for (const ev of g.events || []) {
      const s = Date.parse(ev.startsAt)
      const e = Date.parse(ev.endsAt)
      if (s <= t && e > t) {
        rows.push({
          key: `e-${g.gameId}-${ev.name}-${ev.startsAt}`,
          gameId: g.gameId,
          gameName: g.gameName,
          kind: 'Event',
          name: ev.name,
          endsAt: ev.endsAt,
          remainingMs: e - t
        })
      }
    }
  }
  return rows.sort((a, b) => a.remainingMs - b.remainingMs)
})

const endingSoonItems = computed(() => {
  const urgent = allActiveDeadlines.value.filter(item => item.remainingMs <= ENDING_SOON_MS)
  return {
    isUrgentWindow: urgent.length > 0,
    items: urgent.length > 0 ? urgent : allActiveDeadlines.value.slice(0, 6)
  }
})

const allActiveRedeemCodes = computed(() => {
  const games = data.value?.games || []
  const t = now.value
  const out = []
  for (const g of games) {
    for (const code of g.redeemCodes || []) {
      if (!code?.code) continue
      const windows = Array.isArray(code.windows) ? code.windows : []
      const liveWindows = windows.filter(w => {
        const exp = Date.parse(w?.expiresAt)
        return Number.isNaN(exp) || exp > t
      })
      if (windows.length > 0 && liveWindows.length === 0) continue
      out.push({
        ...code,
        gameId: g.gameId,
        gameName: g.gameName,
        checkKey: `code:${g.gameId}:${code.code}`
      })
    }
  }
  return out
})

const rosterOverview = computed(() => {
  const t = now.value
  return GAMES.map(g => {
    const gf = data.value?.games?.find(item => item.gameId === g.id)
    const liveBanners = (gf?.banners || []).filter(b => Date.parse(b.startsAt) <= t && Date.parse(b.endsAt) > t).length
    const liveEvents = (gf?.events || []).filter(e => Date.parse(e.startsAt) <= t && Date.parse(e.endsAt) > t).length
    const reset = getResetInfo(g.id, t)
    return {
      id: g.id,
      name: g.name,
      liveBanners,
      liveEvents,
      version: gf?.version?.current ? formatVer(gf.version.current) : 'TBA',
      dailyIn: reset.dailyIn,
      resetLabel: reset.label
    }
  })
})

const resetInfo = computed(() => getResetInfo(active.value, now.value))

const ongoingBanners = computed(() => {
  const list = feed.value?.banners || []
  const t = now.value
  return list.filter(b => Date.parse(b.startsAt) <= t && Date.parse(b.endsAt) > t)
})

const upcomingBanners = computed(() => {
  const list = feed.value?.banners || []
  const t = now.value
  return list.filter(b => Date.parse(b.startsAt) > t)
})

const bannerSections = computed(() => [
  { key: 'ongoing', title: 'Ongoing', items: ongoingBanners.value, empty: 'No ongoing banners right now.' },
  { key: 'upcoming', title: 'Upcoming', items: upcomingBanners.value, empty: 'No upcoming banners announced yet.' }
])

const ongoingEvents = computed(() => {
  const list = feed.value?.events || []
  const t = now.value
  return list.filter(e => Date.parse(e.startsAt) <= t && Date.parse(e.endsAt) > t)
})

const upcomingEvents = computed(() => {
  const list = feed.value?.events || []
  const t = now.value
  return list.filter(e => Date.parse(e.startsAt) > t)
})

const eventSections = computed(() => [
  { key: 'ongoing', title: 'Ongoing', items: ongoingEvents.value, empty: 'No ongoing events right now.' },
  { key: 'upcoming', title: 'Upcoming', items: upcomingEvents.value, empty: 'No upcoming events announced yet.' }
])

const redeemCodes = computed(() => {
  const t = now.value
  return (feed.value?.redeemCodes || [])
    .map(code => {
      const windows = Array.isArray(code.windows) ? code.windows : []
      const liveWindows = windows.filter(window => {
        const expiresAt = Date.parse(window?.expiresAt)
        return Number.isNaN(expiresAt) || expiresAt > t
      })
      if (windows.length > 0 && liveWindows.length === 0) return null

      const isActive = liveWindows.some(window => {
        const startsAt = Date.parse(window?.startsAt)
        const expiresAt = Date.parse(window?.expiresAt)
        return !Number.isNaN(startsAt) && !Number.isNaN(expiresAt) && startsAt <= t && t < expiresAt
      })
      const isUpcoming = liveWindows.some(window => {
        const startsAt = Date.parse(window?.startsAt)
        const expiresAt = Date.parse(window?.expiresAt)
        return !Number.isNaN(startsAt) && !Number.isNaN(expiresAt) && t < startsAt
      })
      const regions = [...new Set(liveWindows.map(window => window?.region?.trim()).filter(Boolean))]
      const status = isActive ? 'active' : isUpcoming ? 'upcoming' : 'unverified'
      const source = code.source || { name: 'Primary source', url: '' }
      if (!code.code) return null
      const key = [code.code, source.url, ...regions, code.verifiedAt].join('-')
      const checkKey = `code:${active.value}:${code.code}`
      const rewards = Array.isArray(code.rewards) ? code.rewards : []
      const verifiedAt = code.verifiedAt && !Number.isNaN(Date.parse(code.verifiedAt)) ? fmtDate(code.verifiedAt) : null
      const statusLabel = { active: 'Active', upcoming: 'Upcoming', unverified: 'Unverified' }[status]
      return {
        ...code,
        status,
        statusLabel,
        key,
        checkKey,
        regions,
        rewards,
        source,
        verifiedAt,
        windows: liveWindows.map(window => ({
          ...window,
          timing: redeemWindowTiming(window),
          dateRange: redeemWindowDates(window)
        }))
      }
    })
    .filter(Boolean)
})

const redeemSync = computed(() => feed.value?.redeemSync)
const redeemSyncState = computed(() => {
  if (redeemSync.value?.status === 'stale') return 'stale'
  if (redeemSync.value?.mode === 'manual-only' || redeemSync.value?.status === 'not-configured') return 'manual'
  if (redeemSync.value?.status === 'ok') return 'ok'
  return 'manual'
})
const redeemSyncTime = computed(() => {
  const value = redeemSync.value?.lastSuccessAt
  return value && !Number.isNaN(Date.parse(value)) ? fmtDate(value) : null
})
const feedSyncTime = computed(() => {
  const value = feed.value?.syncedAt
  return value && !Number.isNaN(Date.parse(value)) ? fmtDate(value) : null
})

function formatVer (value) {
  const s = String(value || '').trim()
  if (!s) return ''
  return /^\d/.test(s) ? `v${s}` : s
}

const versionSummary = computed(() => {
  const v = feed.value?.version
  if (v?.next?.startsAt) {
    if (v.next.number && v.next.number !== 'TBA') return `${formatVer(v.next.number)} soon`
    return 'Next update soon'
  }
  if (v?.current) return formatVer(v.current)
  return 'Schedule TBA'
})

const copiedCode = ref('')
let copyResetTimer

async function copyCode (code) {
  try {
    if (navigator.clipboard?.writeText) {
      await navigator.clipboard.writeText(code)
    } else {
      const textarea = document.createElement('textarea')
      textarea.value = code
      textarea.style.position = 'fixed'
      textarea.style.opacity = '0'
      document.body.appendChild(textarea)
      textarea.select()
      document.execCommand('copy')
      textarea.remove()
    }
    copiedCode.value = code
    clearTimeout(copyResetTimer)
    copyResetTimer = setTimeout(() => { copiedCode.value = '' }, 2000)
  } catch {
    copiedCode.value = ''
  }
}

onUnmounted(() => clearTimeout(copyResetTimer))

function redeemWindowTiming (window) {
  const startsAt = Date.parse(window?.startsAt)
  const expiresAt = Date.parse(window?.expiresAt)
  const t = now.value
  if (!Number.isNaN(startsAt) && t < startsAt) return `starts in ${formatShortDuration(startsAt - t)}`
  if (!Number.isNaN(expiresAt) && t < expiresAt) return `expires in ${formatShortDuration(expiresAt - t)}`
  if (!Number.isNaN(expiresAt)) return `ended ${fmtDate(expiresAt)}`
  return 'expiry unconfirmed'
}

function redeemWindowDates (window) {
  const startsAt = window?.startsAt ? fmtDate(window.startsAt) : null
  const expiresAt = window?.expiresAt ? fmtDate(window.expiresAt) : null
  if (startsAt && expiresAt) return `${startsAt} to ${expiresAt}`
  if (expiresAt) return `Expires ${expiresAt}`
  if (startsAt) return `Starts ${startsAt}`
  return 'Expiry date not confirmed'
}

function splitByType (list) {
  const characters = list.filter(b => b.type === 'character')
  const weapons = list.filter(b => b.type !== 'character')
  return [
    characters.length ? { label: 'Characters', items: characters } : null,
    weapons.length ? { label: 'Weapons', items: weapons } : null
  ].filter(Boolean)
}

function itemCountdown (item) {
  const s = Date.parse(item.startsAt)
  const e = Date.parse(item.endsAt)
  const t = now.value
  if (t < s) return `starts in ${formatShortDuration(s - t)}`
  if (t <= e) return countdown(item.endsAt)
  return 'ended'
}

function getArtFallback (img) {
  const fallbackId = isOverview.value ? GAMES[0].id : active.value
  if (!img) return `/game-hub/art/${fallbackId}.jpg`
  return img.startsWith('http') ? `/game-hub/api/img?u=${encodeURIComponent(img)}` : img
}

function onImgError (event) {
  const el = event.target
  const fallbackId = isOverview.value ? GAMES[0].id : active.value
  const fallback = `/game-hub/art/${fallbackId}.jpg`
  if (el && !el.dataset.fallbackApplied) {
    el.dataset.fallbackApplied = 'true'
    el.src = fallback
  }
}
</script>

<template>
  <NuxtLayout>
    <a class="skip-link" href="#main">Skip to content</a>

    <header class="site-header">
      <div class="header-inner">
        <a href="/game-hub/" class="brand" aria-label="Lyravein Game Hub home">
          <svg class="brand-mark" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true">
            <path d="M21 12.79A9 9 0 1 1 11.21 3 7 7 0 0 0 21 12.79z" />
          </svg>
          <span class="brand-name">Lyravein</span>
          <span class="brand-sub">Game Hub</span>
        </a>

        <nav class="nav-desktop" aria-label="Section navigation">
          <template v-if="isOverview">
            <a href="#ending-soon" class="nav-link">Deadlines</a>
            <a href="#all-codes" class="nav-link">Codes</a>
            <a href="#roster" class="nav-link">Roster</a>
          </template>
          <template v-else>
            <a href="#version" class="nav-link">Version</a>
            <a href="#banners" class="nav-link">Banners</a>
            <a href="#events" class="nav-link">Events</a>
            <a href="#codes" class="nav-link">Codes</a>
            <a href="#news" class="nav-link">News</a>
          </template>
          <a href="https://lyravein.my.id/" class="nav-portfolio">Portfolio</a>
        </nav>

        <button
          ref="menuToggleRef"
          type="button"
          class="menu-toggle"
          :aria-expanded="String(menuOpen)"
          aria-controls="mobile-drawer"
          @click="menuOpen = !menuOpen"
        >
          {{ menuOpen ? 'Close' : 'Menu' }}
        </button>
      </div>

      <nav
        id="mobile-drawer"
        class="mobile-drawer"
        aria-label="Mobile navigation"
        :hidden="!menuOpen"
      >
        <div class="mobile-drawer-inner">
          <template v-if="isOverview">
            <a href="#ending-soon" @click="closeMenu(false)">Ending Soon <span>01</span></a>
            <a href="#all-codes" @click="closeMenu(false)">Active Codes <span>02</span></a>
            <a href="#roster" @click="closeMenu(false)">All Games Roster <span>03</span></a>
          </template>
          <template v-else>
            <a href="#version" @click="closeMenu(false)">Version <span>01</span></a>
            <a href="#banners" @click="closeMenu(false)">Banners <span>02</span></a>
            <a href="#events" @click="closeMenu(false)">Events <span>03</span></a>
            <a href="#codes" @click="closeMenu(false)">Redeem Codes <span>04</span></a>
            <a href="#news" @click="closeMenu(false)">Announcements <span>05</span></a>
          </template>
          <a href="https://lyravein.my.id/" @click="closeMenu(false)">Main Portfolio <span>lyravein.my.id</span></a>
        </div>
      </nav>
    </header>

    <main id="main" class="shell">
      <div v-if="error" class="feed-error" role="alert">
        <span>Unable to load live game feeds right now. Please try refreshing.</span>
        <button type="button" class="btn-copy" @click="refresh()">Retry</button>
      </div>

      <section class="hero" aria-labelledby="hub-title">
        <div class="hero-top">
          <div>
            <p class="hero-kicker">Multi-Game Schedule &amp; Feed Tracker / UTC+7</p>
            <h1 id="hub-title">Live game schedules, <em>in one place.</em></h1>
          </div>
          <p class="hero-lead">
            Active banners, timed events, server resets, redeem codes, and official announcements across five live-service games.
          </p>
        </div>

        <div class="games-bar" role="tablist" aria-label="Select game or overview">
          <button
            v-for="(tab, idx) in TABS"
            :id="`tab-${tab.id}`"
            :key="tab.id"
            :ref="el => { if (el) tabRefs[idx] = el }"
            type="button"
            class="game-tab"
            :class="{ active: tab.id === active }"
            role="tab"
            :aria-selected="String(tab.id === active)"
            aria-controls="game-panel"
            :tabindex="tab.id === active ? 0 : -1"
            @click="selectTab(tab.id)"
            @keydown="onTabKeydown($event, idx)"
          >
            <span>{{ tab.name }}</span>
            <span v-if="tab.id === 'overview' && endingSoonItems.isUrgentWindow" class="tab-count">
              ({{ endingSoonItems.items.length }})
            </span>
            <span v-else-if="tab.id !== 'overview' && gameActiveCount(tab.id) > 0" class="tab-count">
              ({{ gameActiveCount(tab.id) }})
            </span>
          </button>
        </div>

        <div v-if="!isOverview && feed && !error" class="summary-strip" aria-label="Active game overview">
          <a href="#version" class="summary-cell">
            <span class="summary-key">Version</span>
            <span class="summary-val">{{ versionSummary }}</span>
          </a>
          <a href="#banners" class="summary-cell">
            <span class="summary-key">Banners</span>
            <span class="summary-val">{{ ongoingBanners.length }} live / {{ upcomingBanners.length }} next</span>
          </a>
          <a href="#events" class="summary-cell">
            <span class="summary-key">Events</span>
            <span class="summary-val">{{ ongoingEvents.length }} active</span>
          </a>
          <a href="#codes" class="summary-cell">
            <span class="summary-key">Redeem Codes</span>
            <span class="summary-val">{{ redeemCodes.length }} active</span>
          </a>
          <div class="summary-cell">
            <span class="summary-key">Daily Reset ({{ resetInfo.label }})</span>
            <span class="summary-val">in {{ resetInfo.dailyIn }}</span>
          </div>
          <div class="summary-cell">
            <span class="summary-key">Weekly Reset</span>
            <span class="summary-val">in {{ resetInfo.weeklyIn }}</span>
          </div>
        </div>
      </section>

      <!-- ================= CROSS-GAME OVERVIEW TAB ================= -->
      <div
        v-if="isOverview && data && !error"
        id="game-panel"
        role="tabpanel"
        aria-labelledby="tab-overview"
      >
        <section id="ending-soon" class="block" aria-labelledby="heading-ending-soon">
          <div class="section-header">
            <div class="section-title-group">
              <span class="section-tag">01 / RADAR</span>
              <h2 id="heading-ending-soon" class="section-title">
                {{ endingSoonItems.isUrgentWindow ? 'Ending Within 72 Hours' : 'Next Upcoming Deadlines' }}
              </h2>
            </div>
            <span class="section-meta">{{ endingSoonItems.items.length }} tracked across 5 games</span>
          </div>

          <div v-if="endingSoonItems.items.length" class="overview-grid">
            <article
              v-for="item in endingSoonItems.items"
              :key="item.key"
              class="urgent-card"
              :class="{ 'urgent-card--soon': item.remainingMs <= ENDING_SOON_MS }"
            >
              <div>
                <div class="urgent-top">
                  <span class="urgent-game">{{ item.gameName }}</span>
                  <span>{{ item.kind }}</span>
                </div>
                <h3 class="urgent-title">{{ item.name }}</h3>
              </div>
              <div class="urgent-foot">
                <span class="countdown-pill">{{ countdown(item.endsAt) }}</span>
                <button
                  type="button"
                  class="check-btn"
                  @click="selectTab(item.gameId)"
                >
                  Open game
                </button>
              </div>
            </article>
          </div>
          <div v-else class="empty-row">
            <span>No active timed banners or events right now across tracked games.</span>
          </div>
        </section>

        <section id="all-codes" class="block" aria-labelledby="heading-all-codes">
          <div class="section-header">
            <div class="section-title-group">
              <span class="section-tag">02 / CODES</span>
              <h2 id="heading-all-codes" class="section-title">Active Redeem Codes (All Games)</h2>
            </div>
            <span class="section-meta">{{ allActiveRedeemCodes.length }} active</span>
          </div>

          <div v-if="allActiveRedeemCodes.length" class="codes-grid">
            <article
              v-for="code in allActiveRedeemCodes"
              :key="code.checkKey"
              class="code-card"
              :class="{ 'card--done': isChecked(code.checkKey) }"
            >
              <div class="code-header">
                <span class="urgent-game">{{ code.gameName }}</span>
                <button
                  type="button"
                  class="check-btn"
                  :aria-pressed="String(isChecked(code.checkKey))"
                  @click="toggleChecked(code.checkKey)"
                >
                  {{ isChecked(code.checkKey) ? 'Claimed' : 'Mark claimed' }}
                </button>
              </div>
              <div class="code-value-row">
                <code class="code-value">{{ code.code }}</code>
                <button
                  type="button"
                  class="btn-copy"
                  :aria-label="`Copy redeem code ${code.code}`"
                  @click="copyCode(code.code)"
                >
                  {{ copiedCode === code.code ? 'Copied' : 'Copy' }}
                </button>
              </div>
              <div v-if="code.rewards?.length" class="chips">
                <span v-for="reward in code.rewards" :key="reward" class="chip-reward">{{ reward }}</span>
              </div>
            </article>
          </div>
          <div v-else class="empty-row">
            <span>No active redeem codes across the five games right now.</span>
          </div>
        </section>

        <section id="roster" class="block" aria-labelledby="heading-roster">
          <div class="section-header">
            <div class="section-title-group">
              <span class="section-tag">03 / ROSTER</span>
              <h2 id="heading-roster" class="section-title">All Tracked Games &amp; Daily Resets</h2>
            </div>
            <span class="section-meta">5 games</span>
          </div>

          <div class="roster-table">
            <button
              v-for="row in rosterOverview"
              :key="row.id"
              type="button"
              class="roster-row"
              @click="selectTab(row.id)"
            >
              <span class="roster-name">{{ row.name }}</span>
              <span class="roster-stat">{{ row.liveBanners }} live banners / {{ row.liveEvents }} events</span>
              <span class="roster-stat">Patch: {{ row.version }}</span>
              <span class="roster-stat">Reset in {{ row.dailyIn }} ({{ row.resetLabel }})</span>
              <span class="roster-open">Inspect</span>
            </button>
          </div>
        </section>
      </div>

      <!-- ================= SINGLE GAME TAB ================= -->
      <div
        v-else-if="feed && !error"
        id="game-panel"
        role="tabpanel"
        :aria-labelledby="`tab-${active}`"
      >
        <section id="version" class="block" aria-labelledby="heading-version">
          <div class="section-header">
            <div class="section-title-group">
              <span class="section-tag">01 / VERSION</span>
              <h2 id="heading-version" class="section-title">Next Version</h2>
            </div>
            <span v-if="feed.version?.current" class="section-meta">Current: {{ formatVer(feed.version.current) }}</span>
          </div>

          <div
            v-if="feed.version?.next?.startsAt"
            class="version-card"
            :style="{ backgroundImage: `url('${getArtFallback(feed.version.image)}')` }"
          >
            <div class="version-overlay">
              <div class="version-top">
                <span class="status-label">
                  <span class="status-dot status-dot--upcoming" aria-hidden="true" />
                  Upcoming Update
                </span>
                <span class="version-countdown">{{ countdown(feed.version.next.startsAt) }}</span>
              </div>
              <div class="version-main">
                <div class="version-numbers">
                  <span>{{ feed.version.current ? formatVer(feed.version.current) : 'Current' }}</span>
                  <span class="version-arrow" aria-hidden="true">-&gt;</span>
                  <span>{{ feed.version.next.number === 'TBA' ? 'Next Update' : formatVer(feed.version.next.number) }}</span>
                </div>
                <span class="version-date">{{ fmtDate(feed.version.next.startsAt) }}</span>
              </div>
            </div>
          </div>

          <div v-else class="empty-row">
            <span>Next version release date for {{ activeGame.name }} has not been announced yet.</span>
            <span v-if="feed.version?.current" class="section-meta">Current patch: {{ formatVer(feed.version.current) }}</span>
          </div>
        </section>

        <section id="banners" class="block" aria-labelledby="heading-banners">
          <div class="section-header">
            <div class="section-title-group">
              <span class="section-tag">02 / BANNERS</span>
              <h2 id="heading-banners" class="section-title">Character &amp; Weapon Banners</h2>
            </div>
            <span class="section-meta">{{ ongoingBanners.length + upcomingBanners.length }} tracked</span>
          </div>

          <template v-if="ongoingBanners.length || upcomingBanners.length">
            <div v-for="sec in bannerSections" :key="sec.key" class="phase-group">
              <div class="phase-head">
                <h3 class="phase-title">
                  <span
                    class="status-dot"
                    :class="sec.key === 'ongoing' ? 'status-dot--live' : 'status-dot--upcoming'"
                    aria-hidden="true"
                  />
                  {{ sec.title }} ({{ sec.items.length }})
                </h3>
              </div>

              <template v-if="sec.items.length">
                <template v-for="sub in splitByType(sec.items)" :key="sub.label">
                  <div class="type-divider">
                    <span>{{ sub.label }}</span>
                  </div>
                  <div class="grid">
                    <article v-for="b in sub.items" :key="b.name + b.startsAt" class="card">
                      <div class="card-media">
                        <img
                          :src="getArtFallback(b.image)"
                          :alt="b.name"
                          width="640"
                          height="360"
                          loading="lazy"
                          @error="onImgError"
                        >
                        <div class="card-media-fade" aria-hidden="true" />
                        <div class="card-badges">
                          <span class="badge-cluster">
                            <span class="media-pill">{{ b.type }}</span>
                            <span
                              v-if="b.source === 'vision-extracted'"
                              class="media-pill media-pill--vision"
                              title="Extracted from official promo artwork"
                            >
                              AI Radar
                            </span>
                          </span>
                          <span
                            class="media-pill"
                            :class="sec.key === 'ongoing' ? 'media-pill--ongoing' : 'media-pill--upcoming'"
                          >
                            {{ sec.title }}
                          </span>
                        </div>
                      </div>
                      <div class="card-body">
                        <div>
                          <h3>{{ b.name }}</h3>
                          <div v-if="b.featured?.length" class="chips">
                            <span v-for="f in b.featured" :key="f.name || f" class="chip-featured">
                              <img
                                v-if="f.image"
                                :src="getArtFallback(f.image)"
                                :alt="f.name"
                                width="20"
                                height="20"
                                class="chip-avatar"
                                loading="lazy"
                                @error="e => e.target.remove()"
                              >
                              {{ f.name || f }}
                            </span>
                          </div>
                        </div>
                        <div class="card-foot">
                          <span class="meta-dates">{{ fmtDate(b.startsAt) }} to {{ fmtDate(b.endsAt) }}</span>
                          <span
                            class="countdown-pill"
                            :class="sec.key === 'ongoing' ? '' : 'countdown-pill--upcoming'"
                          >
                            {{ itemCountdown(b) }}
                          </span>
                        </div>
                      </div>
                    </article>
                  </div>
                </template>
              </template>
              <p v-else class="empty-inline">{{ sec.empty }}</p>
            </div>
          </template>

          <div v-else class="empty-row">
            <span>No active or upcoming banners are currently scheduled for {{ activeGame.name }}.</span>
          </div>
        </section>

        <section id="events" class="block" aria-labelledby="heading-events">
          <div class="section-header">
            <div class="section-title-group">
              <span class="section-tag">03 / EVENTS</span>
              <h2 id="heading-events" class="section-title">Events &amp; Activities</h2>
            </div>
            <span class="section-meta">{{ ongoingEvents.length + upcomingEvents.length }} tracked</span>
          </div>

          <template v-if="ongoingEvents.length || upcomingEvents.length">
            <div v-for="sec in eventSections" :key="sec.key" class="phase-group">
              <div class="phase-head">
                <h3 class="phase-title">
                  <span
                    class="status-dot"
                    :class="sec.key === 'ongoing' ? 'status-dot--live' : 'status-dot--upcoming'"
                    aria-hidden="true"
                  />
                  {{ sec.title }} ({{ sec.items.length }})
                </h3>
              </div>

              <div v-if="sec.items.length" class="grid">
                <article
                  v-for="e in sec.items"
                  :key="e.name + e.startsAt"
                  class="card"
                  :class="{ 'card--done': isChecked(`event:${active}:${e.name}:${e.startsAt}`) }"
                >
                  <div class="card-media">
                    <img
                      :src="getArtFallback(e.image)"
                      :alt="e.name"
                      width="640"
                      height="360"
                      loading="lazy"
                      @error="onImgError"
                    >
                    <div class="card-media-fade" aria-hidden="true" />
                    <div class="card-badges">
                      <span class="badge-cluster">
                        <span
                          class="media-pill"
                          :class="sec.key === 'ongoing' ? 'media-pill--ongoing' : 'media-pill--upcoming'"
                        >
                          {{ sec.title }} Event
                        </span>
                        <span
                          v-if="e.source === 'vision-extracted'"
                          class="media-pill media-pill--vision"
                          title="Extracted from official promo artwork"
                        >
                          AI Radar
                        </span>
                      </span>
                      <a
                        v-if="e.url"
                        :href="e.url"
                        target="_blank"
                        rel="noopener noreferrer"
                        class="event-link"
                      >
                        Details
                      </a>
                    </div>
                  </div>
                  <div class="card-body">
                    <div>
                      <h3>{{ e.name }}</h3>
                      <div v-if="e.rewards?.length" class="chips">
                        <span v-for="r in e.rewards" :key="r" class="chip-reward">{{ r }}</span>
                      </div>
                    </div>
                    <div class="card-foot">
                      <span class="meta-dates">{{ fmtDate(e.startsAt) }} to {{ fmtDate(e.endsAt) }}</span>
                      <div class="card-actions-inline">
                        <span
                          class="countdown-pill"
                          :class="sec.key === 'ongoing' ? '' : 'countdown-pill--upcoming'"
                        >
                          {{ itemCountdown(e) }}
                        </span>
                        <button
                          type="button"
                          class="check-btn"
                          :aria-pressed="String(isChecked(`event:${active}:${e.name}:${e.startsAt}`))"
                          @click="toggleChecked(`event:${active}:${e.name}:${e.startsAt}`)"
                        >
                          {{ isChecked(`event:${active}:${e.name}:${e.startsAt}`) ? 'Done' : 'Mark done' }}
                        </button>
                      </div>
                    </div>
                  </div>
                </article>
              </div>
              <p v-else class="empty-inline">{{ sec.empty }}</p>
            </div>
          </template>

          <div v-else class="empty-row">
            <span>No active or upcoming timed events are currently listed for {{ activeGame.name }}.</span>
          </div>
        </section>

        <section id="codes" class="block" aria-labelledby="heading-codes">
          <div class="section-header">
            <div class="section-title-group">
              <span class="section-tag">04 / CODES</span>
              <h2 id="heading-codes" class="section-title">Active Redeem Codes</h2>
            </div>
            <span class="section-meta">{{ redeemCodes.length }} available</span>
          </div>

          <div class="codes-sync" :class="redeemSyncState" role="status">
            <span
              class="status-dot"
              :class="redeemSyncState === 'ok' ? 'status-dot--live' : redeemSyncState === 'manual' ? 'status-dot--upcoming' : ''"
              aria-hidden="true"
            />
            <span v-if="redeemSyncState === 'stale'">Automatic code source temporarily unavailable (showing fallback)</span>
            <span v-else-if="redeemSyncState === 'ok'">Automatic redeem feed synced</span>
            <span v-else>Community and manual verification</span>
            <span>/ Checked {{ redeemSyncTime || feedSyncTime || 'recently' }}</span>
          </div>

          <div v-if="redeemCodes.length" class="codes-grid">
            <article
              v-for="code in redeemCodes"
              :key="code.key + (code.source?.name || '')"
              class="code-card"
              :class="{ 'card--done': isChecked(code.checkKey) }"
            >
              <div class="code-header">
                <span class="status-badge" :class="code.status">{{ code.statusLabel }}</span>
                <div class="card-actions-inline">
                  <span v-if="code.regions.length" class="code-regions">
                    <span v-for="region in code.regions" :key="region" class="region-badge">{{ region }}</span>
                  </span>
                  <button
                    type="button"
                    class="check-btn"
                    :aria-pressed="String(isChecked(code.checkKey))"
                    @click="toggleChecked(code.checkKey)"
                  >
                    {{ isChecked(code.checkKey) ? 'Claimed' : 'Mark claimed' }}
                  </button>
                </div>
              </div>

              <div class="code-value-row">
                <code class="code-value">{{ code.code }}</code>
                <button
                  type="button"
                  class="btn-copy"
                  :aria-label="`Copy redeem code ${code.code}`"
                  @click="copyCode(code.code)"
                >
                  {{ copiedCode === code.code ? 'Copied' : 'Copy' }}
                </button>
              </div>

              <p v-if="code.verifiedAt" class="meta-dates">Verified {{ code.verifiedAt }}</p>

              <div v-if="code.windows.length" class="code-windows">
                <div v-for="(window, index) in code.windows" :key="(window.region || 'r') + index" class="code-window">
                  <span class="code-window-region">{{ window.region || 'Global' }}</span>
                  <span class="code-window-timing">{{ window.timing }}</span>
                  <span>{{ window.dateRange }}</span>
                </div>
              </div>
              <p v-else class="meta-dates">Expiry date not confirmed</p>

              <div v-if="code.rewards.length" class="chips" aria-label="Rewards">
                <span v-for="reward in code.rewards" :key="reward" class="chip-reward">{{ reward }}</span>
              </div>

              <a
                v-if="code.source?.url"
                class="code-source"
                :href="code.source.url"
                target="_blank"
                rel="noopener noreferrer"
              >
                Source: {{ code.source.name || 'Official notice' }}
              </a>
              <span v-else class="meta-dates">Source unavailable</span>
            </article>
          </div>

          <div v-else class="empty-row">
            <span>No active redeem codes for {{ activeGame.name }} right now.</span>
          </div>
        </section>

        <section id="news" class="block" aria-labelledby="heading-news">
          <div class="section-header">
            <div class="section-title-group">
              <span class="section-tag">05 / NEWS</span>
              <h2 id="heading-news" class="section-title">Latest Announcements</h2>
            </div>
            <span class="section-meta">Last 5 days ({{ feed.news.length }})</span>
          </div>

          <div v-if="feed.news.length" class="grid">
            <a
              v-for="n in feed.news"
              :key="n.url"
              :href="n.url"
              target="_blank"
              rel="noopener noreferrer"
              class="card news-card"
            >
              <div class="card-media">
                <img
                  :src="getArtFallback(n.image)"
                  :alt="n.title"
                  width="640"
                  height="360"
                  loading="lazy"
                  @error="onImgError"
                >
                <div class="card-media-fade" aria-hidden="true" />
              </div>
              <div class="card-body">
                <h3>{{ n.title }}</h3>
                <div class="card-foot">
                  <span class="meta-dates">{{ fmtDate(n.publishedAt) }}</span>
                  <span class="news-hint">Read notice</span>
                </div>
              </div>
            </a>
          </div>

          <div v-else class="empty-row">
            <span>No official announcements published in the last 5 days for {{ activeGame.name }}.</span>
          </div>
        </section>
      </div>

      <div v-else-if="!error" class="empty-row">
        <span>Loading live game feeds...</span>
      </div>
    </main>

    <footer class="site-footer">
      <div class="footer-inner">
        <div class="footer-meta">
          <span class="footer-sync">
            <span class="status-dot status-dot--live" aria-hidden="true" />
            Last synced: {{ data?.syncedAt ? fmtDate(data.syncedAt) : 'never' }} (WIB)
          </span>
          <span>Data sourced from official game feeds, wikis, and public APIs.</span>
        </div>

        <nav class="footer-links" aria-label="Footer navigation">
          <a href="https://lyravein.my.id/">Main Portfolio</a>
          <template v-if="isOverview">
            <a href="#ending-soon">Deadlines</a>
            <a href="#all-codes">Codes</a>
            <a href="#roster">Roster</a>
          </template>
          <template v-else>
            <a href="#version">Version</a>
            <a href="#banners">Banners</a>
            <a href="#events">Events</a>
            <a href="#codes">Codes</a>
            <a href="#news">News</a>
          </template>
        </nav>
      </div>
    </footer>
  </NuxtLayout>
</template>
