import { fetchNews } from './hoyolab-news.js'

const HOYO_DATE = /(\d{4})\/(\d{1,2})\/(\d{1,2})\s+(\d{1,2}):(\d{2})/g

function toUtcIsoFromServer(y, m, d, hh, mm) {
  const ms = Date.UTC(Number(y), Number(m) - 1, Number(d), Number(hh), Number(mm)) - 8 * 3600e3
  const dt = new Date(ms)
  return Number.isNaN(dt.getTime()) ? null : dt.toISOString()
}

function parseHoyoDuration(text, fallbackStart) {
  const s = String(text || '')
  const afterUpdate = s.match(/After the Version\s+\d+\.\d+\s+update\s*[–-]\s*(\d{4})\/(\d{1,2})\/(\d{1,2})\s+(\d{1,2}):(\d{2})/i)
  if (afterUpdate) {
    return {
      startsAt: fallbackStart,
      endsAt: toUtcIsoFromServer(afterUpdate[1], afterUpdate[2], afterUpdate[3], afterUpdate[4], afterUpdate[5])
    }
  }
  const matches = [...s.matchAll(HOYO_DATE)]
  if (matches.length >= 2) {
    const start = toUtcIsoFromServer(matches[0][1], matches[0][2], matches[0][3], matches[0][4], matches[0][5])
    const end = toUtcIsoFromServer(matches[1][1], matches[1][2], matches[1][3], matches[1][4], matches[1][5])
    if (start && end && start !== end) return { startsAt: start, endsAt: end }
    return { startsAt: fallbackStart, endsAt: end || start }
  }
  if (matches.length === 1) {
    return {
      startsAt: fallbackStart,
      endsAt: toUtcIsoFromServer(matches[0][1], matches[0][2], matches[0][3], matches[0][4], matches[0][5])
    }
  }
  return { startsAt: null, endsAt: null }
}

function extractZzzRewards(text) {
  const out = []
  const s = String(text || '')
  for (const m of s.matchAll(/(Polychrome(?:s)?|Encrypted Master Tape|Master Tape|Boopon|Hamster Cage Pass|Dennies)\s*[×x]\s*([\d,]+)/gi)) {
    const qty = m[2].replace(/,+$/, '')
    out.push(`${m[1].replace(/s$/i, '')} x${qty}`)
  }
  if (!out.length) {
    if (/S-Rank Agent\s+([A-Z][a-zA-Z0-9-]+)/.test(s)) {
      const m = s.match(/S-Rank Agent\s+([A-Z][a-zA-Z0-9-]+)/)
      if (m) out.push(`S-Rank Agent ${m[1]}`)
    }
    if (/Bangboo\s+([A-Z][a-zA-Z0-9-]+)/.test(s)) {
      const m = s.match(/Bangboo\s+([A-Z][a-zA-Z0-9-]+)/)
      if (m) out.push(`Bangboo ${m[1]}`)
    }
    if (/Polychrome/i.test(s)) out.push('Polychromes')
    if (/Hamster Cage Pass/i.test(s)) out.push('Hamster Cage Pass')
  }
  return [...new Set(out)].slice(0, 4)
}

function matchNewsArt(name, newsList) {
  const norm = String(name || '').toLowerCase().replace(/[^a-z0-9\s]/g, '').trim()
  if (!norm) return null
  const hit = newsList.find(n => {
    const title = String(n.title || '').toLowerCase().replace(/[^a-z0-9\s]/g, '')
    return n.image && title.includes(norm)
  })
  return hit ? { image: hit.image, url: hit.url } : null
}

async function fetchBannersFromAnnouncements({ fetchJson, newsList }) {
  const channelPosts = newsList
    .filter(n => /Limited-Time Channels|Signal Search/i.test(n.title || ''))
    .slice(0, 2)
  if (!channelPosts.length) return []

  const banners = []
  for (const channelPost of channelPosts) {
    const postId = channelPost.url.split('/').pop()
    try {
      const res = await fetchJson(`https://bbs-api-os.hoyolab.com/community/post/wapi/getPostFull?post_id=${postId}`)
      const raw = res.data?.post?.post?.structured_content
      if (!raw) continue
      const blocks = JSON.parse(raw)
      const fullText = blocks.map(b => typeof b.insert === 'string' ? b.insert : '').join('')
      const { startsAt: parsedStart, endsAt: parsedEnd } = parseHoyoDuration(fullText, channelPost.publishedAt)
      const startsAt = parsedStart || channelPost.publishedAt
      const endsAt = parsedEnd || new Date(Date.now() + 20 * 86400e3).toISOString()

      const indices = []
      for (let i = 0; i < blocks.length; i++) {
        if (typeof blocks[i].insert === 'string' && blocks[i].insert.includes('Signal Search Details')) {
          indices.push(i)
        }
      }

      for (let k = 0; k < indices.length; k++) {
        const startIdx = indices[k]
        const endIdx = k + 1 < indices.length ? indices[k + 1] : blocks.length
        const headerText = blocks[startIdx].insert
        const cleanName = headerText.replace(/[\n"']/g, '').replace(/Signal Search Details/i, '').trim()

        let img = null
        let charName = null
        let type = 'character'

        for (let j = startIdx; j < endIdx; j++) {
          if (typeof blocks[j].insert === 'string') {
            const mChar = blocks[j].insert.match(/limited S-Rank (Agent|W-Engine)\s+([^(]+)/i)
            if (mChar) {
              type = mChar[1].toLowerCase() === 'agent' ? 'character' : 'weapon'
              charName = mChar[2].trim()
            }
          }
          if (blocks[j].insert?.image && !img) {
            img = blocks[j].insert.image
          }
        }

        banners.push({
          type,
          name: cleanName || `Signal Search ${k + 1}`,
          startsAt,
          endsAt,
          featured: charName ? [charName] : [],
          image: img,
        })
      }
    } catch (e) {
      console.warn('[zzz] banner parse failed:', e.message)
    }
  }
  return banners
}

async function fetchEventsFromAnnouncements({ fetchJson, newsList }) {
  const events = []
  const seen = new Set()

  // 1. Parse the main Version Update Announcement for all ongoing + upcoming version events.
  const updatePost = newsList.find(n => /Version\s+\d+\.\d+.*Update Announcement/i.test(n.title || ''))
  if (updatePost) {
    try {
      const postId = updatePost.url.split('/').pop()
      const res = await fetchJson(`https://bbs-api-os.hoyolab.com/community/post/wapi/getPostFull?post_id=${postId}`)
      const raw = res.data?.post?.post?.structured_content
      if (raw) {
        const blocks = JSON.parse(raw)
        const fullText = blocks.map(b => typeof b.insert === 'string' ? b.insert : '').join('')
        const startPos = fullText.search(/(?:^|\n)(?:\d+\.\s*)?New Events\b/i)
        if (startPos !== -1) {
          const rest = fullText.slice(startPos)
          const stopMatch = rest.slice(20).search(/\n(?:\d+\.\s*(?:New|Other|Adjustments|Optimizations|Bug Fixes)|Other Updates|Adjustments & Optimizations)/i)
          const evSection = stopMatch === -1 ? rest : rest.slice(0, stopMatch + 20)

          for (const chunk of evSection.split(/\n•\s+/).slice(1)) {
            const lines = chunk.split('\n').map(l => l.trim()).filter(Boolean)
            if (lines.length < 2) continue
            const name = lines[0].replace(/^["“]|["”]$/g, '').trim()
            if (!name || name.length > 90) continue
            const durLine = lines.find(l => /Event Duration:/i.test(l))
            if (!durLine) continue
            const { startsAt, endsAt } = parseHoyoDuration(durLine, updatePost.publishedAt)
            if (!endsAt) continue
            const key = name.toLowerCase()
            if (seen.has(key)) continue
            seen.add(key)

            const matched = matchNewsArt(name, newsList)
            events.push({
              name,
              startsAt: startsAt || updatePost.publishedAt,
              endsAt,
              rewards: extractZzzRewards(chunk),
              image: matched?.image || updatePost.image || null,
              url: matched?.url || updatePost.url
            })
          }
        }
      }
    } catch (e) {
      console.warn('[zzz] update announcement event parse failed:', e.message)
    }
  }

  // 2. Also parse standalone "Event Details" posts in parallel (for events published outside the update notes).
  const detailPosts = newsList
    .filter(n => /Event Details$/i.test(n.title || ''))
    .slice(0, 6)
    .filter(post => {
      const cleanTitle = (post.title || '')
        .replace(/\s*Event Details$/i, '')
        .replace(/^["“]|["”]$/g, '')
        .trim()
      return Boolean(cleanTitle) && !seen.has(cleanTitle.toLowerCase())
    })

  const detailResults = await Promise.all(detailPosts.map(async post => {
    const cleanTitle = (post.title || '')
      .replace(/\s*Event Details$/i, '')
      .replace(/^["“]|["”]$/g, '')
      .trim()
    try {
      const postId = post.url.split('/').pop()
      const res = await fetchJson(`https://bbs-api-os.hoyolab.com/community/post/wapi/getPostFull?post_id=${postId}`)
      const raw = res.data?.post?.post?.structured_content
      if (!raw) return null
      const blocks = JSON.parse(raw)
      const fullText = blocks.map(b => typeof b.insert === 'string' ? b.insert : '').join('')
      const durBlock = fullText.slice(0, 500)
      const { startsAt, endsAt } = parseHoyoDuration(durBlock, post.publishedAt)
      if (!endsAt) return null
      return {
        name: cleanTitle,
        startsAt: startsAt || post.publishedAt,
        endsAt,
        rewards: extractZzzRewards(fullText),
        image: post.image || null,
        url: post.url
      }
    } catch (e) {
      console.warn('[zzz] event detail parse failed:', e.message)
      return null
    }
  }))

  for (const ev of detailResults) {
    if (!ev) continue
    const key = ev.name.toLowerCase()
    if (seen.has(key)) continue
    seen.add(key)
    events.push(ev)
  }

  return events
}

export async function buildFeed({ fetchJson, game }) {
  let news = []
  let banners = []
  let events = []
  let version = {}
  try {
    const [notices, eventPosts] = await Promise.all([
      fetchNews({ fetchJson, gid: 8, type: 1, pageSize: 20 }),
      fetchNews({ fetchJson, gid: 8, type: 2, pageSize: 8 }).catch(() => [])
    ])
    const seen = new Set()
    news = [...eventPosts, ...notices]
      .filter(item => item?.url && !seen.has(item.url) && seen.add(item.url))
      .sort((a, b) => Date.parse(b.publishedAt) - Date.parse(a.publishedAt))

    const verMatch = notices
      .map(n => String(n.title || '').match(/Version\s+(\d+\.\d+)/i))
      .find(Boolean)
    if (verMatch) version = { current: verMatch[1] }

    const [parsedBanners, parsedEvents] = await Promise.all([
      fetchBannersFromAnnouncements({ fetchJson, newsList: notices }),
      fetchEventsFromAnnouncements({ fetchJson, newsList: news })
    ])
    banners = parsedBanners
    events = parsedEvents
  } catch (e) {
    console.warn('[zzz] auto feed fetch failed:', e.message)
  }
  return {
    gameId: 'zzz',
    gameName: game.name,
    version,
    banners,
    events,
    news,
    redeemCodes: [],
    syncedAt: new Date().toISOString(),
  }
}
