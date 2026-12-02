import { sharedImageCache } from '../utils/img-cache.js'
import { fetchUpstreamImage, isAllowedImageUrl } from '../utils/img-proxy.js'

export default defineEventHandler(async (event) => {
  const raw = getQuery(event).u
  let target
  try {
    target = new URL(String(raw || ''))
  } catch {
    throw createError({ statusCode: 400, statusMessage: 'bad url' })
  }
  if (!isAllowedImageUrl(target)) {
    throw createError({ statusCode: 403, statusMessage: 'host not allowed' })
  }

  const cacheKey = target.toString()
  let asset = sharedImageCache.get(cacheKey)
  let cacheStatus = 'HIT'

  if (!asset) {
    cacheStatus = 'MISS'
    try {
      asset = await sharedImageCache.coalesce(cacheKey, async () => {
        const fetched = await fetchUpstreamImage(target)
        sharedImageCache.set(cacheKey, fetched)
        return fetched
      })
    } catch (err) {
      throw createError({
        statusCode: err?.statusCode || 502,
        statusMessage: err?.statusMessage || 'upstream fetch failed'
      })
    }
  }

  setHeader(event, 'content-type', asset.contentType)
  setHeader(event, 'cache-control', 'public, max-age=86400, s-maxage=604800')
  setHeader(event, 'etag', asset.etag)
  setHeader(event, 'x-img-cache', cacheStatus)
  setHeader(event, 'x-content-type-options', 'nosniff')
  setHeader(event, 'content-security-policy', "default-src 'none'; sandbox")

  if (typeof getHeader === 'function' && getHeader(event, 'if-none-match') === asset.etag) {
    setResponseStatus(event, 304)
    return ''
  }

  return asset.body
})
