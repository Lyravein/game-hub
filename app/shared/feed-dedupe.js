// Shared deduplication helpers for both nightly sync and live API responses.
const NOISE_WORDS = new Set([
  're', 'factor', 'headhunting', 'headhunter', 'chartered', 'arsenal', 'issue',
  'armaments', 'collab', 'rerun', 'limited', 'banner', 'event', 'weapon',
  'character', 'the', 'of', 'in', 'to', 'a', 'an', 'for', 'and'
])

function tokenize(value) {
  return (String(value || '').toLowerCase().match(/[a-z0-9]+/g) || [])
    .filter(token => token.length > 1 && !NOISE_WORDS.has(token))
}

function featuredNames(item) {
  if (!Array.isArray(item?.featured)) return []
  return item.featured
    .map(entry => (typeof entry === 'string' ? entry : entry?.name || '').trim().toLowerCase())
    .filter(Boolean)
}

function windowsOverlap(a, b) {
  const aStart = Date.parse(a?.startsAt)
  const aEnd = Date.parse(a?.endsAt)
  const bStart = Date.parse(b?.startsAt)
  const bEnd = Date.parse(b?.endsAt)
  if ([aStart, aEnd, bStart, bEnd].some(Number.isNaN)) return true
  const pad = 2 * 24 * 3600 * 1000
  return aStart <= bEnd + pad && bStart <= aEnd + pad
}

function isEditDistanceAtMostOne(a, b) {
  if (a === b) return true
  const la = a.length
  const lb = b.length
  if (Math.abs(la - lb) > 1 || Math.min(la, lb) < 5) return false
  let i = 0
  let j = 0
  let edits = 0
  while (i < la && j < lb) {
    if (a[i] === b[j]) {
      i++
      j++
    } else {
      if (++edits > 1) return false
      if (la > lb) i++
      else if (lb > la) j++
      else { i++; j++ }
    }
  }
  if (i < la || j < lb) edits++
  return edits <= 1
}

function titlesMatch(aName, bName) {
  const normA = String(aName || '').trim().toLowerCase()
  const normB = String(bName || '').trim().toLowerCase()
  if (!normA || !normB) return false
  if (normA === normB) return true
  const tA = [...new Set(tokenize(normA))]
  const tB = [...new Set(tokenize(normB))]
  if (tA.length === 0 || tB.length === 0) return false
  const usedB = new Set()
  let overlap = 0
  for (const tokenA of tA) {
    const hitIdx = tB.findIndex((tokenB, idx) => !usedB.has(idx) && isEditDistanceAtMostOne(tokenA, tokenB))
    if (hitIdx !== -1) {
      usedB.add(hitIdx)
      overlap++
    }
  }
  const minSize = Math.min(tA.length, tB.length)
  return overlap >= 2 && overlap / minSize >= 0.65
}

function isDuplicateBanner(existing, candidate) {
  const sameType = (existing.type || '') === (candidate.type || '')
  if (sameType && titlesMatch(existing.name, candidate.name) && windowsOverlap(existing, candidate)) {
    return true
  }

  // Match same-type banners sharing the same primary featured 5-star/6-star during an overlapping run
  // (never collapse distinct banners that merely share 4-star rate-ups like Danjin/Baizhi).
  if (sameType && windowsOverlap(existing, candidate)) {
    const fA = featuredNames(existing)
    const fB = featuredNames(candidate)
    if (fA.length && fB.length && fA[0] === fB[0]) {
      return true
    }
  }

  // Vision-extracted banner reusing the exact same promo image as an official banner of the same type.
  if (
    sameType &&
    candidate.source === 'vision-extracted' &&
    existing.image &&
    candidate.image &&
    existing.image === candidate.image &&
    windowsOverlap(existing, candidate)
  ) {
    return true
  }

  return false
}

function mergeBannerPair(primary, secondary) {
  // Always prefer non-vision official/manual metadata over vision-extracted entries.
  const keepPrimary = primary.source !== 'vision-extracted' || secondary.source === 'vision-extracted'
  const base = keepPrimary ? primary : secondary
  const extra = keepPrimary ? secondary : primary

  const preferLocalArt = (a, b) => {
    if (a && a.startsWith('/game-hub/art/banners/')) return a
    if (b && b.startsWith('/game-hub/art/banners/')) return b
    return a || b || null
  }

  return {
    ...base,
    image: preferLocalArt(base.image, extra.image),
    featured: base.featured?.length ? base.featured : (extra.featured || [])
  }
}

export function dedupeBanners(banners) {
  if (!Array.isArray(banners)) return []
  const out = []
  for (const banner of banners) {
    if (!banner || !banner.name) continue
    const idx = out.findIndex(existing => isDuplicateBanner(existing, banner))
    if (idx === -1) {
      out.push(banner)
    } else {
      out[idx] = mergeBannerPair(out[idx], banner)
    }
  }
  return out
}

export function dedupeEvents(events) {
  if (!Array.isArray(events)) return []
  const out = []
  for (const ev of events) {
    if (!ev || !ev.name) continue
    const idx = out.findIndex(existing => titlesMatch(existing.name, ev.name) && windowsOverlap(existing, ev))
    if (idx === -1) {
      out.push(ev)
    } else {
      const primary = out[idx]
      const keepPrimary = primary.source !== 'vision-extracted' || ev.source === 'vision-extracted'
      const base = keepPrimary ? primary : ev
      const extra = keepPrimary ? ev : primary
      out[idx] = {
        ...base,
        image: base.image || extra.image || null,
        url: base.url || extra.url || '',
        rewards: base.rewards?.length ? base.rewards : (extra.rewards || [])
      }
    }
  }
  return out
}

export function dedupeNews(news) {
  if (!Array.isArray(news)) return []
  const seenUrls = new Set()
  const seenTitles = new Set()
  const out = []
  for (const item of news) {
    if (!item || !item.title) continue
    const urlKey = String(item.url || '').trim().toLowerCase()
    const titleKey = String(item.title).trim().toLowerCase().replace(/\s+/g, ' ')
    if ((urlKey && seenUrls.has(urlKey)) || seenTitles.has(titleKey)) continue
    if (urlKey) seenUrls.add(urlKey)
    seenTitles.add(titleKey)
    out.push(item)
  }
  return out
}
