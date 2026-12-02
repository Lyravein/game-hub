// Baseline HTTP security headers for all Nitro routes.
export default defineEventHandler((event) => {
  setHeader(event, 'x-content-type-options', 'nosniff')
  setHeader(event, 'referrer-policy', 'strict-origin-when-cross-origin')
  setHeader(event, 'x-frame-options', 'SAMEORIGIN')
})
