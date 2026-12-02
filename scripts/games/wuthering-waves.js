const BASE_JSON = 'https://hw-media-cdn-mingchao.kurogame.com/akiwebsite/website2.0/json/G152/en'

// Article pages carry no cover field, so the hero image lives inside the body HTML.
function extractFirstImage(html) {
  const m = String(html || '').match(/src="(https:\/\/[^"]+?\.(?:jpe?g|png|webp))"/i)
  return m ? m[1] : null
}

function parseKuroTime(str) {
  const m = String(str || '').match(/(\d{4}-\d{2}-\d{2})\s+(\d{2}:\d{2})/)
  if (!m) return null
  const dt = new Date(`${m[1]}T${m[2]}:00+08:00`)
  return Number.isNaN(dt.getTime()) ? null : dt.toISOString()
}

export function parseConveneHtml(html) {
  const out = []
  // Note: Kuro sometimes writes "Conven" (typo missing 'e'), so match Conven(?:e)?
  const sectionRe = /\[([^\]]+)\]\s*Featured\s+(Resonator|Weapon)\s+Conven(?:e)?/gi
  const heads = [...String(html || '').matchAll(sectionRe)]
  const seenBanners = new Set()

  for (let i = 0; i < heads.length; i++) {
    const head = heads[i]
    const bannerTitle = head[1].trim()
    const type = head[2].toLowerCase() === 'resonator' ? 'character' : 'weapon'
    const key = `${type}:${bannerTitle.toLowerCase()}`
    if (seenBanners.has(key)) continue

    const startIdx = head.index
    const nextIdx = heads.slice(i + 1).find(h => h[1].trim().toLowerCase() !== bannerTitle.toLowerCase())?.index ?? html.length
    const block = html.slice(startIdx, nextIdx)

    const plain = block.replace(/<[^>]+>/g, ' ').replace(/&nbsp;/g, ' ').replace(/\s+/g, ' ')
    const mFive = plain.match(/5-Star\s+(?:Resonator|Weapon)\s*:\s*([^,]+?)(?:,|4-Star|receive)/i)
    if (!mFive) continue
    const name = mFive[1].trim()

    const mFour = plain.match(/4-Star\s+(?:Resonators|Weapons)\s*:\s*([^.]+?)(?:receive|will|$)/i)
    const fourStars = mFour
      ? mFour[1].replace(/\band\b/gi, ',').split(',').map(s => s.trim()).filter(Boolean)
      : []

    const mDate = plain.match(/(\d{4}-\d{2}-\d{2}\s+\d{2}:\d{2})\s*[-–]\s*(\d{4}-\d{2}-\d{2}\s+\d{2}:\d{2})/)
    if (!mDate) continue
    const startsAt = parseKuroTime(mDate[1])
    const endsAt = parseKuroTime(mDate[2])
    if (!startsAt || !endsAt) continue

    const mImg = block.match(/src="(https:\/\/[^"]+?\.(?:jpe?g|png|webp))"/i)
    const displayName = bannerTitle.toLowerCase().includes(name.toLowerCase())
      ? bannerTitle
      : `${bannerTitle}: ${name}`
    seenBanners.add(key)
    out.push({
      type,
      name: displayName,
      startsAt,
      endsAt,
      featured: [name, ...fourStars],
      image: mImg ? mImg[1] : null
    })
  }
  return out
}

function parsePatchNoteEvents(html, patchPublishedAt, patchUrl, patchCover, menuArtByTitle) {
  const out = []
  const plain = String(html || '')
    .replace(/<br\s*\/?>/gi, '\n')
    .replace(/<\/(p|div|li|h\d)>/gi, '\n')
    .replace(/<[^>]+>/g, '')
    .replace(/&nbsp;/g, ' ')
    .replace(/&amp;/g, '&')
    .replace(/&mdash;/g, ', ')
    .replace(/\r/g, '')

  const startIdx = plain.search(/\[Special Events\]/i)
  if (startIdx === -1) return out

  const rest = plain.slice(startIdx)
  const stopIdx = rest.search(/\n(?:✦New Merch|✦New Challenge|✦Other New Content|\[Adjustments)/i)
  const block = stopIdx === -1 ? rest : rest.slice(0, stopIdx)

  const headRe = /\[([^\]]+)\]\s*([^\n]*Event[^\n]*)/gi
  const heads = [...block.matchAll(headRe)]
  for (let i = 0; i < heads.length; i++) {
    const name = heads[i][1].trim()
    if (/^Special Events$/i.test(name)) continue
    const chunkStart = heads[i].index
    const chunkEnd = i + 1 < heads.length ? heads[i + 1].index : block.length
    const chunk = block.slice(chunkStart, chunkEnd)

    const durLine = chunk.split('\n').find(l => /Duration/i.test(l))
    if (!durLine) continue

    const dates = [...durLine.matchAll(/(\d{4}-\d{2}-\d{2}\s+\d{2}:\d{2})/g)].map(m => parseKuroTime(m[1])).filter(Boolean)
    let startsAt = null
    let endsAt = null
    if (dates.length >= 2) {
      startsAt = dates[0]
      endsAt = dates[1]
    } else if (dates.length === 1) {
      startsAt = patchPublishedAt
      endsAt = dates[0]
    }
    if (!endsAt) continue

    const eventType = heads[i][2].trim()
    const matchedMenu = menuArtByTitle.find(it => it.title.toLowerCase().includes(name.toLowerCase()))
    out.push({
      name,
      startsAt: startsAt || patchPublishedAt,
      endsAt,
      rewards: eventType ? [eventType] : [],
      image: matchedMenu?.image || patchCover || null,
      url: matchedMenu?.url || patchUrl
    })
  }
  return out
}

export async function buildFeed({ fetchJson, game }) {
  let news = []
  let banners = []
  let events = []
  let version = {}

  if (fetchJson) {
    // Memoize article fetches per sync run so news, convene, and patch-note lookups reuse responses.
    const articleCache = new Map()
    const getArticle = (id) => {
      if (!articleCache.has(id)) {
        articleCache.set(id, fetchJson(`${BASE_JSON}/article/${id}.json`).catch(() => null))
      }
      return articleCache.get(id)
    }
    const getCover = async (id) => {
      const art = await getArticle(id)
      return extractFirstImage(art?.articleContent)
    }

    try {
      const menu = await fetchJson(`${BASE_JSON}/ArticleMenu.json`)
      if (Array.isArray(menu)) {
        menu.sort((a, b) => Date.parse(b.startTime) - Date.parse(a.startTime))
        const verMatch = menu
          .map(item => String(item.articleTitle || '').match(/Version\s+(\d+\.\d+)/i))
          .find(Boolean)
        version = verMatch ? { current: verMatch[1] } : {}

        const picked = menu.slice(0, 12)
        news = await Promise.all(picked.map(async item => ({
          title: item.articleTitle,
          url: `https://wutheringwaves.kurogames.com/en/main/news/detail/${item.articleId}`,
          image: item.suggestCover || await getCover(item.articleId),
          publishedAt: new Date(item.startTime.replace(' ', 'T') + '+08:00').toISOString(),
          category: item.articleTypeName || 'announcement'
        })))

        // Parse up to 2 recent Convene announcements so both ongoing Phase I and upcoming Phase II are covered.
        const conveneItems = menu
          .filter(m => /convene/i.test(m.articleTitle || ''))
          .slice(0, 2)
        const conveneArts = await Promise.all(conveneItems.map(item => getArticle(item.articleId)))
        for (const art of conveneArts) {
          if (art?.articleContent) banners.push(...parseConveneHtml(art.articleContent))
        }

        // Parse ongoing & upcoming events from the newest Version Patch Notes.
        const patchNoteItem = menu.find(m => /Patch Notes for Version/i.test(m.articleTitle || ''))
        if (patchNoteItem) {
          try {
            const patchArt = await getArticle(patchNoteItem.articleId)
            const patchUrl = `https://wutheringwaves.kurogames.com/en/main/news/detail/${patchNoteItem.articleId}`
            const patchPublishedAt = new Date(patchNoteItem.startTime.replace(' ', 'T') + '+08:00').toISOString()
            const patchCover = patchNoteItem.suggestCover || extractFirstImage(patchArt?.articleContent)

            const previewItems = menu.filter(m => /Event Preview|Battle Rush/i.test(m.articleTitle || '')).slice(0, 6)
            const menuArtByTitle = await Promise.all(previewItems.map(async m => ({
              title: m.articleTitle || '',
              url: `https://wutheringwaves.kurogames.com/en/main/news/detail/${m.articleId}`,
              image: m.suggestCover || await getCover(m.articleId)
            })))

            events = parsePatchNoteEvents(
              patchArt?.articleContent || '',
              patchPublishedAt,
              patchUrl,
              patchCover,
              menuArtByTitle
            )
          } catch (e) {
            console.warn('[wuthering-waves] patch notes event parse failed:', e.message)
          }
        }
      }
    } catch (e) {
      console.warn('[wuthering-waves] live fetch failed:', e.message)
    }
  }

  return {
    gameId: game.id,
    gameName: game.name,
    version,
    banners,
    events,
    news,
    redeemCodes: [],
    syncedAt: new Date().toISOString(),
  }
}
