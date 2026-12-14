/**
 * Subtitle session helpers (pure).
 *
 * A session records where a subtitle came from so it can be re-aligned to the
 * edited song later WITHOUT re-running Whisper/Gemini:
 *  - the source cues (original audio-file time),
 *  - the audio windows that were used,
 *  - the text clip ids that were created, with a snapshot of each clip at
 *    creation time (used to detect manual edits),
 *  - the source type ('whisper').
 */

/** Source types a subtitle session can have. */
export const SUBTITLE_SOURCE_TYPES = ['whisper']

/**
 * A session is usable only when its source type is known. Older/experimental
 * state may contain a session with an unknown source type (e.g. a removed
 * feature); those are ignored safely instead of crashing or showing actions.
 * A session without an explicit source type is treated as Whisper (legacy).
 */
export function isSupportedSubtitleSession(session) {
  if (!session || typeof session !== 'object') return false
  const type = session.sourceType
  if (type === undefined || type === null || type === '') return true
  return SUBTITLE_SOURCE_TYPES.includes(type)
}

const MIN_OVERLAP_SEC = 0.05

function finite(value, fallback = 0) {
  const num = Number(value)
  return Number.isFinite(num) ? num : fallback
}

function round3(value) {
  return Math.round(value * 1000) / 1000
}

/** Accept camelCase (frontend) or snake_case (backend) window shapes. */
export function normalizeAudioWindows(list) {
  return (Array.isArray(list) ? list : [])
    .map((window) => ({
      sourceStart: Number(window?.sourceStart ?? window?.source_start),
      sourceEnd: Number(window?.sourceEnd ?? window?.source_end),
      timelineStart: Number(window?.timelineStart ?? window?.timeline_start),
    }))
    .filter(
      (window) =>
        Number.isFinite(window.sourceStart) &&
        Number.isFinite(window.sourceEnd) &&
        Number.isFinite(window.timelineStart) &&
        window.sourceEnd > window.sourceStart &&
        window.timelineStart >= 0,
    )
    .sort((a, b) => a.timelineStart - b.timelineStart || a.sourceStart - b.sourceStart)
}

/**
 * Map a source-audio range onto the current windows. Returns the earliest
 * matching timeline range, or null when the range is no longer used.
 */
export function mapSourceRangeToTimeline(sourceStart, sourceEnd, windows) {
  const list = normalizeAudioWindows(windows)
  if (list.length === 0) return null
  const start = Number(sourceStart)
  const end = Number(sourceEnd)
  if (!Number.isFinite(start) || !Number.isFinite(end) || end <= start) return null

  let best = null
  for (const window of list) {
    const overlapStart = Math.max(start, window.sourceStart)
    const overlapEnd = Math.min(end, window.sourceEnd)
    if (overlapEnd - overlapStart < MIN_OVERLAP_SEC) continue
    const timelineStart = window.timelineStart + (overlapStart - window.sourceStart)
    const timelineEnd = timelineStart + (overlapEnd - overlapStart)
    if (!best || timelineStart < best.start) {
      best = { start: round3(timelineStart), end: round3(timelineEnd) }
    }
  }
  return best
}

/**
 * Reverse map a timeline cue back to its source-audio range, using the windows
 * that produced it. Falls back to identity when there are no windows.
 */
export function timelineCueToSourceRange(cue, windows) {
  const list = normalizeAudioWindows(windows)
  const start = Number(cue?.start)
  const end = Number(cue?.end)
  if (!Number.isFinite(start) || !Number.isFinite(end) || end <= start) return null
  if (list.length === 0) {
    return { sourceStart: round3(start), sourceEnd: round3(end) }
  }

  let best = null
  for (const window of list) {
    const windowEnd = window.timelineStart + (window.sourceEnd - window.sourceStart)
    const overlapStart = Math.max(start, window.timelineStart)
    const overlapEnd = Math.min(end, windowEnd)
    if (overlapEnd - overlapStart < MIN_OVERLAP_SEC) continue
    const sourceStart = window.sourceStart + (overlapStart - window.timelineStart)
    const sourceEnd = sourceStart + (overlapEnd - overlapStart)
    if (!best || overlapStart < best.overlapStart) {
      best = {
        overlapStart,
        sourceStart: round3(sourceStart),
        sourceEnd: round3(sourceEnd),
      }
    }
  }
  return best ? { sourceStart: best.sourceStart, sourceEnd: best.sourceEnd } : null
}

/** Style signature of a text clip (everything that is not its time/text). */
export function styleSignature(clip) {
  const pick = (key) => clip?.[key]
  return JSON.stringify({
    preset: pick('preset'),
    font: pick('font'),
    fontSize: pick('fontSize'),
    color: pick('color'),
    bold: pick('bold'),
    background: pick('background'),
    backgroundColor: pick('backgroundColor'),
    backgroundOpacity: pick('backgroundOpacity'),
    align: pick('align'),
    x: pick('x'),
    y: pick('y'),
    fadeIn: pick('fadeIn'),
    fadeOut: pick('fadeOut'),
  })
}

/**
 * A recorded clip is considered manually edited when its text, timing or style
 * no longer matches the snapshot taken when it was created. Manually edited
 * clips are never overwritten by "Sesuaikan subtitle".
 */
export function isTextClipManuallyEdited(clip, snapshot) {
  if (!clip || !snapshot) return true
  const near = (a, b) => Math.abs(finite(a) - finite(b)) <= 0.02
  if (String(clip.text ?? '') !== String(snapshot.text ?? '')) return true
  if (!near(clip.start, snapshot.start)) return true
  const duration = finite(clip.end) - finite(clip.start)
  if (!near(duration, snapshot.duration)) return true
  if (snapshot.styleSignature && styleSignature(clip) !== snapshot.styleSignature) return true
  return false
}

/** Build the per-clip snapshot stored in the session. */
export function buildClipSnapshot(clip, sourceRange) {
  return {
    start: round3(finite(clip?.start)),
    duration: round3(finite(clip?.end) - finite(clip?.start)),
    text: String(clip?.text ?? ''),
    styleSignature: styleSignature(clip),
    sourceStart: round3(finite(sourceRange?.sourceStart)),
    sourceEnd: round3(finite(sourceRange?.sourceEnd)),
  }
}

/**
 * Decide whether the "song changed" banner should appear. Pure boolean: it has
 * no side effects, so rendering the banner never runs any action. The banner is
 * hidden when there is no session (old projects) or when the user dismissed the
 * current arrangement.
 */
export function shouldShowAudioChangedBanner({
  sessions,
  currentFingerprint,
  dismissedFingerprint,
}) {
  const list = (Array.isArray(sessions) ? sessions : []).filter(
    (session) => session && session.fingerprint && isSupportedSubtitleSession(session),
  )
  if (list.length === 0) return false
  const latest = [...list].sort(
    (a, b) => Number(b.createdAt || 0) - Number(a.createdAt || 0),
  )[0]
  if (!latest.fingerprint || currentFingerprint === latest.fingerprint) return false
  if (dismissedFingerprint && currentFingerprint === dismissedFingerprint) return false
  return true
}

/**
 * Work out which recorded text clips to move for "Sesuaikan subtitle", without
 * mutating anything. Clips that were manually edited are never included, and
 * clips whose source cue is no longer inside the used windows are reported.
 */
export function planSubtitleAdjustment(session, currentClips, windows) {
  const updates = []
  let skippedManual = 0
  let skippedOutside = 0
  // Ignore a session whose source type is unknown (e.g. from a removed feature)
  // instead of crashing or re-aligning clips it should not touch.
  if (!isSupportedSubtitleSession(session)) {
    return { updates, skippedManual, skippedOutside }
  }
  const clipsById = new Map(
    (Array.isArray(currentClips) ? currentClips : []).map((clip) => [clip.id, clip]),
  )

  for (const id of session?.textClipIds || []) {
    const clip = clipsById.get(id)
    const snapshot = session?.snapshots?.[id]
    if (!clip || !snapshot) continue
    if (isTextClipManuallyEdited(clip, snapshot)) {
      skippedManual += 1
      continue
    }
    const mapped = mapSourceRangeToTimeline(
      snapshot.sourceStart,
      snapshot.sourceEnd,
      windows,
    )
    if (!mapped || mapped.end - mapped.start < 0.1) {
      skippedOutside += 1
      continue
    }
    updates.push({
      id,
      start: mapped.start,
      duration: mapped.end - mapped.start,
      sourceStart: snapshot.sourceStart,
      sourceEnd: snapshot.sourceEnd,
    })
  }

  return { updates, skippedManual, skippedOutside }
}
