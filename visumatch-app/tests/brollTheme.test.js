import test from 'node:test'
import assert from 'node:assert/strict'
import {
  buildThemeSession,
  normalizeTheme,
  reusableTheme,
  themeSimilarity,
} from '../src/utils/brollTheme.js'

const windows = [{ sourceStart: 10, sourceEnd: 60, timelineStart: 0 }]

test('buildThemeSession binds a theme to the audio fingerprint', () => {
  const session = buildThemeSession({ theme: '  rainy   neon city ', fingerprint: 'abc', windows })
  assert.equal(session.theme, 'rainy neon city')
  assert.equal(session.fingerprint, 'abc')
  assert.equal(session.windows.length, 1)
})

test('buildThemeSession rejects an empty theme or missing fingerprint', () => {
  assert.equal(buildThemeSession({ theme: '', fingerprint: 'abc' }), null)
  assert.equal(buildThemeSession({ theme: 'rainy city', fingerprint: '' }), null)
})

test('reusableTheme reuses only for the same audio fingerprint', () => {
  const session = buildThemeSession({ theme: 'rainy neon city', fingerprint: 'abc', windows })
  assert.equal(reusableTheme(session, 'abc'), 'rainy neon city')
  assert.equal(reusableTheme(session, 'changed'), '')
  assert.equal(reusableTheme(session, 'abc', { forceNew: true }), '')
  assert.equal(reusableTheme(null, 'abc'), '')
})

test('a changed audio arrangement invalidates the stored theme', () => {
  const session = buildThemeSession({ theme: 'rainy neon city', fingerprint: 'abc' })
  // Simulate a trim/split that changes the windows fingerprint.
  const newFingerprint = 'def'
  assert.equal(reusableTheme(session, newFingerprint), '')
})

test('normalizeTheme collapses whitespace and caps length', () => {
  assert.equal(normalizeTheme('  a   b  '), 'a b')
  assert.equal(normalizeTheme('x'.repeat(200)).length, 100)
})

test('themeSimilarity reports Jaccard overlap of theme tokens', () => {
  assert.equal(themeSimilarity('rainy neon city night', 'rainy neon city night'), 1)
  assert.equal(themeSimilarity('rainy neon city night', 'sunny desert road'), 0)
  const partial = themeSimilarity('rainy neon city', 'rainy neon street')
  assert.ok(partial > 0 && partial < 1)
})
