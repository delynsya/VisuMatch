import test from 'node:test'
import assert from 'node:assert/strict'
import { audioWindowsFingerprint, buildAudioWindows } from '../src/utils/audioWindows.js'
import {
  buildClipSnapshot,
  isSupportedSubtitleSession,
  isTextClipManuallyEdited,
  mapSourceRangeToTimeline,
  normalizeAudioWindows,
  planSubtitleAdjustment,
  shouldShowAudioChangedBanner,
  styleSignature,
  timelineCueToSourceRange,
} from '../src/utils/subtitleSessions.js'

const clip = (overrides = {}) => ({
  mediaId: 7,
  start: 0,
  offsetStart: 0,
  offsetEnd: 10,
  volume: 1,
  muted: false,
  fadeIn: 0,
  fadeOut: 0,
  ...overrides,
})

const textClip = (overrides = {}) => ({
  id: 't-1',
  text: 'line one',
  start: 0,
  end: 3,
  duration: 3,
  preset: 'default',
  font: 'sans',
  fontSize: 4,
  color: '#fff',
  bold: true,
  background: true,
  backgroundColor: '#000',
  backgroundOpacity: 0.5,
  align: 'center',
  x: 50,
  y: 80,
  fadeIn: 0,
  fadeOut: 0,
  ...overrides,
})

test('normalizeAudioWindows accepts camelCase and snake_case', () => {
  const windows = normalizeAudioWindows([
    { source_start: 10, source_end: 20, timeline_start: 5 },
    { sourceStart: 0, sourceEnd: 10, timelineStart: 0 },
  ])
  assert.deepEqual(windows, [
    { sourceStart: 0, sourceEnd: 10, timelineStart: 0 },
    { sourceStart: 10, sourceEnd: 20, timelineStart: 5 },
  ])
})

test('mapSourceRangeToTimeline follows trim, split and move', () => {
  // Trimmed intro: source 28-60 sits at timeline 0.
  assert.deepEqual(
    mapSourceRangeToTimeline(30, 34, [
      { sourceStart: 28, sourceEnd: 60, timelineStart: 0 },
    ]),
    { start: 2, end: 6 },
  )
  // Split at 30: second part at timeline 40.
  assert.deepEqual(
    mapSourceRangeToTimeline(34, 38, [
      { sourceStart: 0, sourceEnd: 30, timelineStart: 0 },
      { sourceStart: 30, sourceEnd: 60, timelineStart: 40 },
    ]),
    { start: 44, end: 48 },
  )
  // Moved clip at timeline 100.
  assert.deepEqual(
    mapSourceRangeToTimeline(25, 29, [
      { sourceStart: 20, sourceEnd: 40, timelineStart: 100 },
    ]),
    { start: 105, end: 109 },
  )
})

test('mapSourceRangeToTimeline returns null when the range is no longer used', () => {
  assert.equal(
    mapSourceRangeToTimeline(20, 25, [
      { sourceStart: 0, sourceEnd: 10, timelineStart: 0 },
      { sourceStart: 50, sourceEnd: 60, timelineStart: 100 },
    ]),
    null,
  )
})

test('timelineCueToSourceRange reverses the mapping', () => {
  const windows = [{ sourceStart: 28, sourceEnd: 60, timelineStart: 0 }]
  assert.deepEqual(timelineCueToSourceRange({ start: 2, end: 6 }, windows), {
    sourceStart: 30,
    sourceEnd: 34,
  })
  // Identity when there are no windows.
  assert.deepEqual(timelineCueToSourceRange({ start: 2, end: 6 }, []), {
    sourceStart: 2,
    sourceEnd: 6,
  })
})

test('isTextClipManuallyEdited detects text, timing and style changes', () => {
  const original = textClip()
  const snapshot = buildClipSnapshot(original, { sourceStart: 0, sourceEnd: 3 })

  assert.equal(isTextClipManuallyEdited(original, snapshot), false)
  assert.equal(isTextClipManuallyEdited({ ...original, text: 'changed' }, snapshot), true)
  assert.equal(isTextClipManuallyEdited({ ...original, start: 5, end: 8 }, snapshot), true)
  assert.equal(isTextClipManuallyEdited({ ...original, color: '#f00' }, snapshot), true)
  assert.equal(
    isTextClipManuallyEdited({ ...original, fontSize: 8 }, snapshot),
    true,
  )
})

test('styleSignature is stable and ignores time/text', () => {
  const a = textClip()
  const b = textClip({ start: 10, end: 13, text: 'other' })
  assert.equal(styleSignature(a), styleSignature(b))
})

test('planSubtitleAdjustment moves unedited clips and skips manual/outside ones', () => {
  const created = textClip({ id: 't-a', start: 0, end: 3 })
  const edited = textClip({ id: 't-b', start: 4, end: 7 })
  const outside = textClip({ id: 't-c', start: 8, end: 10 })

  const session = {
    textClipIds: ['t-a', 't-b', 't-c'],
    snapshots: {
      't-a': buildClipSnapshot(created, { sourceStart: 0, sourceEnd: 3 }),
      't-b': buildClipSnapshot(edited, { sourceStart: 4, sourceEnd: 7 }),
      // Source 20-22 is no longer inside the used window (0-10).
      't-c': buildClipSnapshot(outside, { sourceStart: 20, sourceEnd: 22 }),
    },
  }
  // User manually moved t-b by 5s.
  const currentClips = [
    created,
    { ...edited, start: 9, end: 12 },
    outside,
  ]
  const windows = [{ sourceStart: 0, sourceEnd: 10, timelineStart: 0 }]

  const plan = planSubtitleAdjustment(session, currentClips, windows)
  assert.deepEqual(plan.updates.map((u) => u.id), ['t-a'])
  assert.equal(plan.skippedManual, 1)
  assert.equal(plan.skippedOutside, 1)
})

test('planSubtitleAdjustment re-aligns to a trimmed/split timeline', () => {
  // Cue originally at source 0-3 of a 10s window starting at timeline 0.
  const original = textClip({ id: 't-a', start: 0, end: 3 })
  const session = {
    textClipIds: ['t-a'],
    snapshots: { 't-a': buildClipSnapshot(original, { sourceStart: 0, sourceEnd: 3 }) },
  }
  // User trimmed the first 2s: used source 2-10 now sits at timeline 0.
  const windows = [{ sourceStart: 2, sourceEnd: 10, timelineStart: 0 }]
  const plan = planSubtitleAdjustment(session, [original], windows)
  // Source 0-3 is clamped to 2-3 -> timeline 0-1.
  assert.deepEqual(plan.updates, [
    { id: 't-a', start: 0, duration: 1, sourceStart: 0, sourceEnd: 3 },
  ])
})

test('fingerprint changes on trim/split/move but not on volume/fade/mute', () => {
  const base = buildAudioWindows([clip({ start: 0, offsetStart: 0, offsetEnd: 10 })], 7)
  const quieter = buildAudioWindows(
    [clip({ start: 0, offsetStart: 0, offsetEnd: 10, volume: 0.3, fadeIn: 2, fadeOut: 1, muted: true })],
    7,
  )
  assert.equal(audioWindowsFingerprint(base), audioWindowsFingerprint(quieter))

  const moved = buildAudioWindows([clip({ start: 5, offsetStart: 0, offsetEnd: 10 })], 7)
  assert.notEqual(audioWindowsFingerprint(base), audioWindowsFingerprint(moved))

  const trimmed = buildAudioWindows([clip({ start: 0, offsetStart: 2, offsetEnd: 10 })], 7)
  assert.notEqual(audioWindowsFingerprint(base), audioWindowsFingerprint(trimmed))

  const split = buildAudioWindows(
    [
      clip({ start: 0, offsetStart: 0, offsetEnd: 5 }),
      clip({ start: 5, offsetStart: 5, offsetEnd: 10 }),
    ],
    7,
  )
  assert.notEqual(audioWindowsFingerprint(base), audioWindowsFingerprint(split))
})

test('shouldShowAudioChangedBanner respects sessions and dismissal', () => {
  // No session (old project) -> never show.
  assert.equal(
    shouldShowAudioChangedBanner({
      sessions: [],
      currentFingerprint: 'aaaa',
      dismissedFingerprint: null,
    }),
    false,
  )

  const session = { fingerprint: 'aaaa', createdAt: 1 }
  // Same arrangement -> hidden.
  assert.equal(
    shouldShowAudioChangedBanner({
      sessions: [session],
      currentFingerprint: 'aaaa',
      dismissedFingerprint: null,
    }),
    false,
  )
  // Changed arrangement -> shown.
  assert.equal(
    shouldShowAudioChangedBanner({
      sessions: [session],
      currentFingerprint: 'bbbb',
      dismissedFingerprint: null,
    }),
    true,
  )
  // Dismissed this exact arrangement -> hidden.
  assert.equal(
    shouldShowAudioChangedBanner({
      sessions: [session],
      currentFingerprint: 'bbbb',
      dismissedFingerprint: 'bbbb',
    }),
    false,
  )
  // Changed again after dismissing -> shown again.
  assert.equal(
    shouldShowAudioChangedBanner({
      sessions: [session],
      currentFingerprint: 'cccc',
      dismissedFingerprint: 'bbbb',
    }),
    true,
  )
})

test('the latest session fingerprint is the one compared', () => {
  const older = { fingerprint: 'aaaa', createdAt: 1 }
  const newer = { fingerprint: 'bbbb', createdAt: 2 }
  // Current equals the newest session -> hidden even though it differs from the older one.
  assert.equal(
    shouldShowAudioChangedBanner({
      sessions: [older, newer],
      currentFingerprint: 'bbbb',
      dismissedFingerprint: null,
    }),
    false,
  )
})

test('a whisper session (or legacy session without a type) is supported', () => {
  assert.equal(isSupportedSubtitleSession({ sourceType: 'whisper' }), true)
  assert.equal(isSupportedSubtitleSession({ fingerprint: 'aaaa' }), true)
  assert.equal(isSupportedSubtitleSession(null), false)
})

test('a session with an unknown source type is ignored safely (no crash, no banner)', () => {
  // Older/experimental editor state (e.g. a removed feature) must never crash or
  // drive actions. Unknown source types are treated as unsupported.
  const unknown = { sourceType: 'some-removed-feature', fingerprint: 'aaaa', createdAt: 1 }
  assert.equal(isSupportedSubtitleSession(unknown), false)

  // No "song changed" banner is shown for an unsupported session.
  assert.equal(
    shouldShowAudioChangedBanner({
      sessions: [unknown],
      currentFingerprint: 'bbbb',
      dismissedFingerprint: null,
    }),
    false,
  )

  // "Sesuaikan subtitle" plans nothing for an unsupported session.
  const plan = planSubtitleAdjustment(
    { ...unknown, textClipIds: ['t-1'], snapshots: {} },
    [{ id: 't-1', text: 'x', start: 0, end: 1 }],
    [{ sourceStart: 0, sourceEnd: 10, timelineStart: 0 }],
  )
  assert.deepEqual(plan.updates, [])
})
