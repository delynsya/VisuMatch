/**
 * Map auto-subtitle cue times (measured in source-audio seconds by Whisper) to
 * absolute timeline seconds, accounting for where the A-Roll audio clip sits on
 * the timeline and how it was trimmed.
 *
 * Without this, a subtitle is placed at its raw audio time even when the audio
 * clip is moved (start > 0) or trimmed (offsetStart > 0), so the text and the
 * song drift apart. Preview and the ASS export both read the resulting
 * timeline start/end, so mapping once here keeps them consistent.
 */

function finite(value, fallback) {
  const num = Number(value)
  return Number.isFinite(num) ? num : fallback
}

function round3(value) {
  return Math.round(value * 1000) / 1000
}

/**
 * Build a source-time -> timeline-time mapper for an audio clip. Returns null
 * when no audio clip is available (caller should use identity mapping).
 */
export function audioTimeToTimelineMapper(clip) {
  if (!clip) return null
  const start = finite(clip.start, 0)
  const offsetStart = finite(clip.offsetStart, finite(clip.sourceIn, 0))
  return (sourceTime) => start + (finite(sourceTime, 0) - offsetStart)
}

/**
 * Convert source-audio cues to timeline cues:
 *  - map through the audio clip position/trim (identity when no clip),
 *  - apply an optional constant shift (fixed-offset correction),
 *  - drop cues that fall entirely outside the audible clip window,
 *  - clamp the rest into the clip window and to >= 0,
 *  - preserve ordering by start time.
 */
export function prepareCuesForTimeline(cues, options = {}) {
  const shift = finite(options.shiftSeconds, 0)
  const mapper = audioTimeToTimelineMapper(options.audioClip || null)

  const clip = options.audioClip || null
  const hasClip = Boolean(clip)
  const offsetStart = hasClip ? finite(clip.offsetStart, finite(clip.sourceIn, 0)) : 0
  const offsetEnd = hasClip
    ? finite(clip.offsetEnd, finite(clip.sourceOut, Number.POSITIVE_INFINITY))
    : Number.POSITIVE_INFINITY

  const result = []
  for (const cue of cues || []) {
    let sourceStart = finite(cue.start, 0)
    let sourceEnd = finite(cue.end, sourceStart)
    if (sourceEnd <= sourceStart) continue

    // Drop cues fully outside the audible region of the clip.
    if (hasClip && (sourceEnd <= offsetStart || sourceStart >= offsetEnd)) continue

    // Clamp partially-outside cues to the audible region.
    if (hasClip) {
      sourceStart = Math.max(sourceStart, offsetStart)
      sourceEnd = Math.min(sourceEnd, offsetEnd)
      if (sourceEnd <= sourceStart) continue
    }

    const map = mapper || ((t) => t)
    const start = Math.max(0, map(sourceStart) + shift)
    const end = Math.max(0, map(sourceEnd) + shift)
    if (end <= start) continue

    result.push({
      start: round3(start),
      end: round3(end),
      text: String(cue.text || ''),
      type: cue.type === 'instrument' ? 'instrument' : 'lyric',
    })
  }

  return result.sort((a, b) => a.start - b.start)
}
