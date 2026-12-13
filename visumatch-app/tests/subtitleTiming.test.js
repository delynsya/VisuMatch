import test from 'node:test'
import assert from 'node:assert/strict'
import { prepareCuesForTimeline, audioTimeToTimelineMapper } from '../src/utils/subtitleTiming.js'

test('identity mapping when there is no audio clip', () => {
  const cues = prepareCuesForTimeline([
    { start: 2, end: 4, text: 'a' },
    { start: 5, end: 6, text: 'b' },
  ])
  assert.deepEqual(cues.map((c) => [c.start, c.end]), [[2, 4], [5, 6]])
})

test('maps source time through a moved audio clip (start offset)', () => {
  // Audio clip sits at timeline 10s, untrimmed (offsetStart 0).
  const cues = prepareCuesForTimeline([{ start: 5, end: 7, text: 'a' }], {
    audioClip: { start: 10, offsetStart: 0, offsetEnd: 200 },
  })
  assert.equal(cues.length, 1)
  assert.equal(cues[0].start, 15)
  assert.equal(cues[0].end, 17)
})

test('maps source time through a front-trimmed audio clip (offsetStart)', () => {
  // Audio trimmed to start at source 5s and placed at timeline 0.
  const mapper = audioTimeToTimelineMapper({ start: 0, offsetStart: 5 })
  assert.equal(mapper(8), 3)
  // A cue before the trim window is dropped; one after is kept and mapped.
  const cues = prepareCuesForTimeline(
    [
      { start: 3, end: 4, text: 'before' },
      { start: 8, end: 10, text: 'inside' },
    ],
    { audioClip: { start: 0, offsetStart: 5, offsetEnd: 100 } },
  )
  assert.equal(cues.length, 1)
  assert.equal(cues[0].text, 'inside')
  assert.equal(cues[0].start, 3)
})

test('global shift corrects a constant offset and preserves order', () => {
  const base = [
    { start: 1, end: 2, text: 'one' },
    { start: 3, end: 4, text: 'two' },
    { start: 5, end: 6, text: 'three' },
  ]
  const shifted = prepareCuesForTimeline(base, { shiftSeconds: 1.5 })
  assert.deepEqual(shifted.map((c) => c.start), [2.5, 4.5, 6.5])
  // Order preserved.
  const order = shifted.map((c) => c.text)
  assert.deepEqual(order, ['one', 'two', 'three'])
  // Negative shift clamps to >= 0 without reordering.
  const back = prepareCuesForTimeline(base, { shiftSeconds: -1.5 })
  assert.deepEqual(back.map((c) => c.start), [0, 1.5, 3.5])
})

test('drops cues fully outside the clip and clamps partial ones', () => {
  const cues = prepareCuesForTimeline(
    [
      { start: 0, end: 2, text: 'early' }, // fully before offsetStart=5
      { start: 4, end: 6, text: 'straddle' }, // straddles the start
      { start: 95, end: 105, text: 'late' }, // straddles the end (offsetEnd=100)
      { start: 120, end: 125, text: 'after' }, // fully after
    ],
    { audioClip: { start: 0, offsetStart: 5, offsetEnd: 100 } },
  )
  const texts = cues.map((c) => c.text)
  assert.deepEqual(texts, ['straddle', 'late'])
  assert.equal(cues[0].start, 0) // clamped from source 4 -> 5 -> timeline 0
  assert.equal(cues[1].end, 95) // clamped from source 105 -> 100 -> timeline 95
})
