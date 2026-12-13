/**
 * Audio windows: the parts of the source song that are still used on the
 * timeline after trimming / splitting / moving audio clips.
 *
 * These helpers are pure so they can be unit-tested and reused by the Generate
 * dialog. A window is `{ sourceStart, sourceEnd, timelineStart }` in seconds:
 *  - sourceStart/sourceEnd are measured in the source audio file,
 *  - timelineStart is where the clip sits on the timeline.
 *
 * Volume, mute and fades are deliberately excluded: they do not change which
 * audio is analysed, so they never invalidate the fingerprint.
 */

/** Default maximum length of the Generate range (timeline seconds). */
export const DEFAULT_RANGE_MAX_SEC = 300

const MIN_WINDOW_SEC = 0.1
const OVERLAP_EPSILON = 0.05

function finite(value, fallback = 0) {
  const num = Number(value)
  return Number.isFinite(num) ? num : fallback
}

function round3(value) {
  return Math.round(value * 1000) / 1000
}

/**
 * Build windows from the audio clips of the project song. Clips without a
 * mediaId are included because legacy projects may not have stored one and a
 * project has a single A-Roll source anyway.
 */
export function buildAudioWindows(audioClips, mediaId = null) {
  return (Array.isArray(audioClips) ? audioClips : [])
    .filter(
      (clip) =>
        clip && (clip.mediaId == null || mediaId == null || clip.mediaId === mediaId),
    )
    .map((clip) => ({
      sourceStart: Math.max(0, finite(clip.offsetStart, finite(clip.sourceIn, 0))),
      sourceEnd: Math.max(0, finite(clip.offsetEnd, finite(clip.sourceOut, 0))),
      timelineStart: Math.max(0, finite(clip.start, 0)),
    }))
    .filter((window) => window.sourceEnd - window.sourceStart >= MIN_WINDOW_SEC)
    .map((window) => ({
      sourceStart: round3(window.sourceStart),
      sourceEnd: round3(window.sourceEnd),
      timelineStart: round3(window.timelineStart),
    }))
    .sort(
      (a, b) => a.timelineStart - b.timelineStart || a.sourceStart - b.sourceStart,
    )
}

export function windowTimelineEnd(window) {
  const start = finite(window?.timelineStart, 0)
  const length = Math.max(0, finite(window?.sourceEnd, 0) - finite(window?.sourceStart, 0))
  return round3(start + length)
}

/** Span and total used duration of the windows. */
export function usedAudioSpan(windows) {
  const list = Array.isArray(windows) ? windows : []
  if (list.length === 0) {
    return { start: 0, end: 0, duration: 0, totalDuration: 0 }
  }
  const start = list[0].timelineStart
  const end = list.reduce((acc, window) => Math.max(acc, windowTimelineEnd(window)), 0)
  const totalDuration = list.reduce(
    (acc, window) => acc + Math.max(0, window.sourceEnd - window.sourceStart),
    0,
  )
  return {
    start: round3(start),
    end: round3(end),
    duration: round3(end - start),
    totalDuration: round3(totalDuration),
  }
}

/** Return the overlapping pairs (for a clear UI/backend error). */
export function findOverlappingWindows(windows) {
  const list = Array.isArray(windows) ? windows : []
  const pairs = []
  for (let index = 1; index < list.length; index += 1) {
    const previous = list[index - 1]
    const current = list[index]
    if (windowTimelineEnd(previous) - current.timelineStart > OVERLAP_EPSILON) {
      pairs.push({ previous, current })
    }
  }
  return pairs
}

/**
 * Default Generate range: the whole used audio, capped at `maxSeconds` so a
 * very long song does not start with a huge request. The caller shows a note
 * when `truncated` is true.
 */
export function defaultRangeForWindows(windows, maxSeconds = DEFAULT_RANGE_MAX_SEC) {
  const span = usedAudioSpan(windows)
  if (span.duration <= 0) return { start: 0, end: 0, truncated: false }
  const limit = Number(maxSeconds) > 0 ? Number(maxSeconds) : DEFAULT_RANGE_MAX_SEC
  const end = Math.min(span.end, span.start + limit)
  return {
    start: span.start,
    end: round3(end),
    truncated: span.end - end > 0.01,
  }
}

/**
 * Stable fingerprint of the audio arrangement (positions, trim, split).
 * Volume/fade/mute are not part of the windows, so changing them never changes
 * the fingerprint. Used to detect "the song changed since the last generate".
 */
export function audioWindowsFingerprint(windows) {
  const list = Array.isArray(windows) ? windows : []
  const payload = list
    .map(
      (window) =>
        `${round3(finite(window.timelineStart, 0))}|${round3(finite(window.sourceStart, 0))}|${round3(finite(window.sourceEnd, 0))}`,
    )
    .join(';')
  // FNV-1a 32-bit: deterministic, tiny, no crypto needed on the client.
  let hash = 0x811c9dc5
  for (let index = 0; index < payload.length; index += 1) {
    hash ^= payload.charCodeAt(index)
    hash = Math.imul(hash, 0x01000193) >>> 0
  }
  return hash.toString(16).padStart(8, '0')
}
