import test from 'node:test'
import assert from 'node:assert/strict'
import {
  DEFAULT_RANGE_MAX_SEC,
  audioWindowsFingerprint,
  buildAudioWindows,
  defaultRangeForWindows,
  findOverlappingWindows,
  usedAudioSpan,
  windowTimelineEnd,
} from '../src/utils/audioWindows.js'

const clip = (overrides = {}) => ({
  mediaId: 7,
  start: 0,
  offsetStart: 0,
  offsetEnd: 10,
  volume: 1,
  fadeIn: 0,
  fadeOut: 0,
  ...overrides,
})

test('buildAudioWindows maps clips to source/timeline windows', () => {
  const windows = buildAudioWindows(
    [
      clip({ start: 20, offsetStart: 5, offsetEnd: 15 }),
      clip({ start: 0, offsetStart: 0, offsetEnd: 10 }),
    ],
    7,
  )
  assert.deepEqual(windows, [
    { sourceStart: 0, sourceEnd: 10, timelineStart: 0 },
    { sourceStart: 5, sourceEnd: 15, timelineStart: 20 },
  ])
  // Sorted by timeline position.
  assert.equal(windows[0].timelineStart, 0)
})

test('buildAudioWindows ignores other media and empty clips', () => {
  const windows = buildAudioWindows(
    [
      clip({ mediaId: 99 }),
      clip({ offsetStart: 4, offsetEnd: 4.05 }),
      clip({ mediaId: null, offsetStart: 1, offsetEnd: 3 }),
    ],
    7,
  )
  assert.deepEqual(windows, [{ sourceStart: 1, sourceEnd: 3, timelineStart: 0 }])
})

test('split clips become separate windows with correct timeline positions', () => {
  const windows = buildAudioWindows(
    [
      clip({ start: 0, offsetStart: 0, offsetEnd: 4 }),
      clip({ start: 4, offsetStart: 4, offsetEnd: 9 }),
    ],
    7,
  )
  assert.equal(windows.length, 2)
  assert.equal(windowTimelineEnd(windows[0]), 4)
  assert.equal(windows[1].sourceStart, 4)
  assert.equal(windows[1].timelineStart, 4)
})

test('usedAudioSpan reports the used span and total source duration', () => {
  const span = usedAudioSpan([
    { sourceStart: 0, sourceEnd: 10, timelineStart: 0 },
    { sourceStart: 5, sourceEnd: 15, timelineStart: 20 },
  ])
  assert.equal(span.start, 0)
  assert.equal(span.end, 30)
  assert.equal(span.duration, 30)
  assert.equal(span.totalDuration, 20)
})

test('defaultRangeForWindows covers the used span and truncates at the cap', () => {
  const short = defaultRangeForWindows([
    { sourceStart: 0, sourceEnd: 20, timelineStart: 0 },
  ])
  assert.deepEqual(short, { start: 0, end: 20, truncated: false })

  const long = defaultRangeForWindows(
    [{ sourceStart: 0, sourceEnd: 900, timelineStart: 0 }],
    300,
  )
  assert.equal(long.start, 0)
  assert.equal(long.end, 300)
  assert.equal(long.truncated, true)

  // Default cap is 5 minutes.
  assert.equal(DEFAULT_RANGE_MAX_SEC, 300)
})

test('fingerprint changes with trim/split/move but not with volume/fade', () => {
  const base = buildAudioWindows([clip({ start: 0, offsetStart: 0, offsetEnd: 10 })], 7)
  const sameArrangementLouder = buildAudioWindows(
    [clip({ start: 0, offsetStart: 0, offsetEnd: 10, volume: 0.4, fadeIn: 2, fadeOut: 1 })],
    7,
  )
  assert.equal(audioWindowsFingerprint(base), audioWindowsFingerprint(sameArrangementLouder))

  const moved = buildAudioWindows([clip({ start: 3, offsetStart: 0, offsetEnd: 10 })], 7)
  assert.notEqual(audioWindowsFingerprint(base), audioWindowsFingerprint(moved))

  const trimmed = buildAudioWindows([clip({ start: 0, offsetStart: 2, offsetEnd: 10 })], 7)
  assert.notEqual(audioWindowsFingerprint(base), audioWindowsFingerprint(trimmed))
})

test('findOverlappingWindows flags clips that overlap on the timeline', () => {
  const overlapping = [
    { sourceStart: 0, sourceEnd: 10, timelineStart: 0 },
    { sourceStart: 20, sourceEnd: 30, timelineStart: 5 },
  ]
  assert.equal(findOverlappingWindows(overlapping).length, 1)

  const adjacent = [
    { sourceStart: 0, sourceEnd: 10, timelineStart: 0 },
    { sourceStart: 10, sourceEnd: 20, timelineStart: 10 },
  ]
  assert.equal(findOverlappingWindows(adjacent).length, 0)
})
