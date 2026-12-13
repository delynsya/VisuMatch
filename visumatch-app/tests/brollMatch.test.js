import test from 'node:test'
import assert from 'node:assert/strict'
import { describeBrollMatch, detectGameTopicName } from '../src/utils/brollMatch.js'

test('describeBrollMatch marks a direct tag match', () => {
  const result = describeBrollMatch('minecraft gameplay', ['minecraft', 'gameplay'])
  assert.equal(result.matchType, 'langsung')
  assert.ok(result.matchedTags.includes('minecraft'))
})

test('describeBrollMatch falls back to "tema terdekat" without a core match', () => {
  const result = describeBrollMatch('minecraft', ['cards', 'poker', 'casino'])
  assert.equal(result.matchType, 'tema terdekat')
})

test('detectGameTopicName recognises known game titles', () => {
  assert.equal(detectGameTopicName('Minecraft - chill building'), 'minecraft')
  assert.equal(detectGameTopicName('fortnite montage'), 'fortnite')
  assert.equal(detectGameTopicName('calm ocean waves'), null)
})
