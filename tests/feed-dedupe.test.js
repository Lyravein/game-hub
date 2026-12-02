import { test } from 'node:test'
import assert from 'node:assert/strict'
import { dedupeBanners, dedupeEvents, dedupeNews } from '../app/shared/feed-dedupe.js'
import { mergeManual } from '../scripts/sync.js'

test('dedupeBanners collapses vision-extracted duplicates and prefers official metadata', () => {
  const banners = [
    {
      type: 'character',
      name: '[To Every Wish Adrift] RE-Factor Headhunting #1',
      startsAt: '2026-11-25T04:00:00.000Z',
      endsAt: '2026-12-16T03:59:00.000Z',
      featured: ['Gilberta'],
      image: 'https://web-static.hg-cdn.com/gilberta.jpg'
    },
    {
      type: 'character',
      name: 'RE-Factor Headhunter #1: To Every Wish Adrift',
      startsAt: '2026-11-25T04:00:00.000Z',
      endsAt: '2026-12-09T03:59:00.000Z',
      featured: ['Gilberta'],
      source: 'vision-extracted',
      image: 'https://web-static.hg-cdn.com/gilberta.jpg'
    }
  ]

  const result = dedupeBanners(banners)
  assert.equal(result.length, 1)
  assert.equal(result[0].name, '[To Every Wish Adrift] RE-Factor Headhunting #1')
  assert.equal(result[0].endsAt, '2026-12-16T03:59:00.000Z')
})

test('dedupeBanners merges overlapping collab reruns by featured operators and keeps local banner art', () => {
  const banners = [
    {
      type: 'character',
      name: 'Sharpened by Flame',
      startsAt: '2026-11-30T15:00:00.000Z',
      endsAt: '2026-12-14T10:59:59.000Z',
      image: null,
      featured: [{ name: 'Kirin R Yato' }, { name: 'Rathalos S Noir Corne' }]
    },
    {
      type: 'character',
      name: 'Collab Rerun: Kirin R Yato',
      startsAt: '2026-11-29T15:00:00.000Z',
      endsAt: '2026-12-13T10:59:59.000Z',
      image: '/game-hub/art/banners/ak-collab-yato.png',
      featured: [{ name: 'Kirin R Yato' }, { name: 'Rathalos S Noir Corne' }]
    }
  ]

  const result = dedupeBanners(banners)
  assert.equal(result.length, 1)
  assert.equal(result[0].image, '/game-hub/art/banners/ak-collab-yato.png')
})

test('dedupeNews collapses identical titles posted under different URLs', () => {
  const items = [
    { title: 'Server Maintenance Notice: December 2', url: 'https://nte.perfectworld.com/en/article/news/gamenews/20261201/265321.html' },
    { title: 'Server Maintenance Notice: December 2', url: 'https://nte.perfectworld.com/en/article/news/gamebroad/20261130/265298.html' }
  ]

  const result = dedupeNews(items)
  assert.equal(result.length, 1)
  assert.equal(result[0].url, items[0].url)
})

test('mergeManual does not overwrite live version or live events with expired manual overrides', () => {
  const now = Date.parse('2026-12-02T00:00:00.000Z')
  const live = {
    gameId: 'arknights-endfield',
    version: { current: 'Patch 1.2', next: { number: '1.3', startsAt: '2026-12-23T04:00:00.000Z' } },
    banners: [],
    events: [{ name: 'Live Event', startsAt: '2026-12-01T00:00:00.000Z', endsAt: '2026-12-20T00:00:00.000Z' }],
    news: []
  }
  const expiredManual = {
    version: { current: 'Old Patch', next: { number: 'TBA', startsAt: '2026-11-19T03:59:00.000Z' } },
    events: [{ name: 'Expired Manual Event', startsAt: '2026-10-15T00:00:00.000Z', endsAt: '2026-11-19T03:59:00.000Z' }]
  }

  const merged = mergeManual(live, expiredManual, now)
  assert.equal(merged.version.current, 'Patch 1.2')
  assert.equal(merged.version.next.number, '1.3')
  assert.equal(merged.events.length, 1)
  assert.equal(merged.events[0].name, 'Live Event')
})

test('dedupeEvents keeps official event over vision-extracted duplicate', () => {
  const events = [
    { name: 'Positional Football Championship', startsAt: '2026-11-21T00:00:00.000Z', endsAt: '2026-12-05T00:00:00.000Z', source: 'vision-extracted' },
    { name: 'Positional Football Championship', startsAt: '2026-11-21T00:00:00.000Z', endsAt: '2026-12-05T00:00:00.000Z', url: 'https://arknights.global/news/1' }
  ]

  const result = dedupeEvents(events)
  assert.equal(result.length, 1)
  assert.equal(result[0].source, undefined)
  assert.equal(result[0].url, 'https://arknights.global/news/1')
})

test('dedupeBanners keeps distinct banners that only share 4-star featured units', () => {
  const banners = [
    {
      type: 'character',
      name: 'Voices on Azure Feathers: Yangyang: Xuanling',
      startsAt: '2026-12-03T02:00:00.000Z',
      endsAt: '2026-12-23T03:59:00.000Z',
      featured: ['Yangyang: Xuanling', 'Danjin', 'Baizhi', 'Yuanwu']
    },
    {
      type: 'character',
      name: 'Blessings From Dewy Winds: Suisui',
      startsAt: '2026-12-03T02:00:00.000Z',
      endsAt: '2026-12-23T03:59:00.000Z',
      featured: ['Suisui', 'Danjin', 'Baizhi', 'Yuanwu']
    }
  ]

  const result = dedupeBanners(banners)
  assert.equal(result.length, 2)
})

test('dedupeEvents collapses 1-letter OCR typos from vision extraction (Whither vs Wither)', () => {
  const events = [
    {
      name: 'Whither the Wind',
      startsAt: '2026-12-06T20:00:00.000Z',
      endsAt: '2026-12-20T19:59:00.000Z',
      rewards: ['Limited-Time Login Event']
    },
    {
      name: 'Wither the Wind',
      startsAt: '2026-12-07T04:00:00.000Z',
      endsAt: '2026-12-21T03:59:00.000Z',
      source: 'vision-extracted',
      rewards: ['Astrite 300']
    }
  ]

  const result = dedupeEvents(events)
  assert.equal(result.length, 1)
  assert.equal(result[0].name, 'Whither the Wind')
  assert.equal(result[0].source, undefined)
})
