export default defineNuxtConfig({
  compatibilityDate: '2026-10-18',
  telemetry: false,
  srcDir: 'app/',
  // App lives under /game-hub/ (Cloudflare Tunnel forwards the path without stripping it).
  app: {
    baseURL: '/game-hub/',
    head: {
      htmlAttrs: { lang: 'en' },
      title: 'Lyravein Game Hub | Live Banners, Events & Codes',
      meta: [
        { name: 'theme-color', content: '#0d0d10' },
        { name: 'description', content: 'Live banners, active events, version schedules, redeem codes, and announcements across Zenless Zone Zero, Arknights: Endfield, Arknights, Wuthering Waves, and NTE.' }
      ],
      link: [
        { rel: 'icon', type: 'image/svg+xml', href: '/game-hub/favicon.svg' },
        { rel: 'preconnect', href: 'https://fonts.googleapis.com' },
        { rel: 'preconnect', href: 'https://fonts.gstatic.com', crossorigin: '' },
        { rel: 'stylesheet', href: 'https://fonts.googleapis.com/css2?family=IBM+Plex+Mono:wght@400;500&family=Newsreader:ital,opsz,wght@0,6..72,400;0,6..72,500;1,6..72,400&display=swap' }
      ]
    }
  },
  css: ['@fontsource/outfit/400.css', '@fontsource/outfit/600.css', '@fontsource/outfit/700.css', '~/assets/css/main.css'],
  nitro: { preset: 'node-server' },
})
