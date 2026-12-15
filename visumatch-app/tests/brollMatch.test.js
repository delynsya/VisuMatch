import test from 'node:test'
import assert from 'node:assert/strict'
import {
  describeBrollClip,
  describeBrollMatch,
  detectGameTopicName,
  MATCH_LEVELS,
  nearestThemeBadge,
} from '../src/utils/brollMatch.js'

test('describeBrollMatch marks a direct tag match', () => {
  const result = describeBrollMatch('minecraft gameplay', ['minecraft', 'gameplay'])
  assert.equal(result.matchType, 'langsung')
  assert.equal(result.matchLevel, MATCH_LEVELS.DIRECT)
  assert.ok(result.matchedTags.includes('minecraft'))
  assert.equal(nearestThemeBadge(result), '')
})

test('describeBrollMatch falls back to "tema terdekat" without a core match', () => {
  const result = describeBrollMatch('minecraft', ['cards', 'poker', 'casino'])
  assert.equal(result.matchType, 'tema terdekat')
  assert.notEqual(result.matchLevel, MATCH_LEVELS.DIRECT)
})

test('describeBrollMatch distinguishes general, metaphor and mood levels', () => {
  assert.equal(
    describeBrollMatch('abstract light', ['light', 'bokeh']).matchLevel,
    MATCH_LEVELS.GENERAL,
  )
  assert.equal(
    describeBrollMatch('minecraft', ['gameplay', 'voxel', 'pixel']).matchLevel,
    MATCH_LEVELS.METAPHOR,
  )
  assert.equal(
    describeBrollMatch('minecraft', ['cards', 'poker', 'casino']).matchLevel,
    MATCH_LEVELS.MOOD,
  )
})

test('non-direct clips always carry the "tema terdekat" badge', () => {
  const samples = [
    { search_query: 'abstract light', tags: 'light, bokeh' },
    { search_query: 'minecraft', tags: 'gameplay, voxel, pixel' },
    { search_query: 'minecraft', tags: 'cards, poker, casino' },
    { search_query: 'jealous woman looking at boyfriend', tags: 'model, portrait, makeup' },
    { search_query: 'couple laughing hugging sunset city', tags: 'buildings, sky, panorama' },
  ]
  for (const broll of samples) {
    const info = describeBrollClip(broll)
    assert.notEqual(info.level, MATCH_LEVELS.DIRECT)
    assert.equal(info.badge, 'tema terdekat')
    assert.equal(nearestThemeBadge(describeBrollMatch(broll.search_query, broll.tags)), 'tema terdekat')
  }
})

test('direct clips do not show the nearest-theme badge', () => {
  const info = describeBrollClip({ search_query: 'couple walking city', tags: 'couple, walking, city' })
  assert.equal(info.level, MATCH_LEVELS.DIRECT)
  assert.equal(info.badge, '')
  assert.equal(info.cocokKarena, 'couple, walking')
})

test('generic words alone never make a clip direct', () => {
  const info = describeBrollClip({ search_query: 'woman street night city', tags: 'woman, street, night, city' })
  assert.notEqual(info.level, MATCH_LEVELS.DIRECT)
  assert.equal(info.badge, 'tema terdekat')
})

test('a theme-fallback clip always carries the nearest-theme badge', () => {
  const info = describeBrollClip({
    search_query: 'rainy neon city',
    tags: 'rainy, neon, city',
    origin: 'auto_theme',
  })
  assert.equal(info.fromTheme, true)
  assert.equal(info.badge, 'tema terdekat')
  assert.notEqual(info.level, MATCH_LEVELS.DIRECT)
})

test('detectGameTopicName recognises known game titles', () => {
  assert.equal(detectGameTopicName('Minecraft - chill building'), 'minecraft')
  assert.equal(detectGameTopicName('fortnite montage'), 'fortnite')
  assert.equal(detectGameTopicName('calm ocean waves'), null)
})
