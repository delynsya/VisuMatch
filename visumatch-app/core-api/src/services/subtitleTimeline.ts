import type { AudioWindow } from './audioWindows.js';
import { windowTimelineEnd } from './audioWindows.js';
import type { SubtitleCue } from './subtitleService.js';

/**
 * Map source-audio subtitle cues onto timeline time using the audio windows
 * that are still used after trimming / splitting / moving the song.
 *
 * Rules (mirrors the B-Roll window mapping):
 *  - a cue fully outside every used window is dropped,
 *  - a partially covered cue is clamped to the window edge,
 *  - a cue that appears in two windows is duplicated, one per window, each with
 *    its own timeline time,
 *  - timing is `timeline = window.timelineStart + (source - window.sourceStart)`.
 *
 * Pure (no I/O) so it is fully unit-testable.
 */

const MIN_CUE_SEC = 0.1;
const MIN_OVERLAP_SEC = 0.05;

function round3(value: number): number {
  return Math.round(value * 1000) / 1000;
}

function finite(value: unknown, fallback = 0): number {
  const num = Number(value);
  return Number.isFinite(num) ? num : fallback;
}

export interface MappedCue extends SubtitleCue {
  /** Original source-audio time (kept for remapping later). */
  sourceStart: number;
  sourceEnd: number;
  /** Which used window this cue landed in (timeline index). */
  windowIndex: number;
}

export interface DroppedCue {
  start: number;
  end: number;
  text: string;
  type: 'lyric' | 'instrument';
  reason: 'outside_used_windows';
}

export interface MapCuesResult {
  cues: MappedCue[];
  dropped: DroppedCue[];
}

/**
 * Map cues through a sorted list of windows. Cues are expected in source time.
 */
export function mapCuesToTimeline(cues: SubtitleCue[], windows: AudioWindow[]): MapCuesResult {
  const result: MappedCue[] = [];
  const dropped: DroppedCue[] = [];
  const safeWindows = Array.isArray(windows) ? windows : [];

  if (safeWindows.length === 0) {
    // No windows: identity mapping (legacy behaviour).
    for (const cue of cues || []) {
      const start = finite(cue.start);
      const end = finite(cue.end);
      if (end <= start) continue;
      result.push({
        start: round3(start),
        end: round3(end),
        text: String(cue.text || ''),
        type: cue.type === 'instrument' ? 'instrument' : 'lyric',
        lowConfidence: cue.lowConfidence === true,
        repeated: cue.repeated === true,
        sourceStart: round3(start),
        sourceEnd: round3(end),
        windowIndex: 0,
      });
    }
    return { cues: result.sort((a, b) => a.start - b.start), dropped };
  }

  for (const cue of cues || []) {
    const cueStart = finite(cue.start);
    const cueEnd = finite(cue.end);
    if (cueEnd - cueStart < MIN_CUE_SEC) continue;

    let placed = false;
    for (let windowIndex = 0; windowIndex < safeWindows.length; windowIndex += 1) {
      const window = safeWindows[windowIndex];
      const overlapStart = Math.max(cueStart, window.sourceStart);
      const overlapEnd = Math.min(cueEnd, window.sourceEnd);
      if (overlapEnd - overlapStart < MIN_OVERLAP_SEC) continue;

      const offset = overlapStart - window.sourceStart;
      const start = window.timelineStart + offset;
      const end = start + (overlapEnd - overlapStart);
      if (end - start < MIN_CUE_SEC) continue;

      result.push({
        start: round3(start),
        end: round3(end),
        text: String(cue.text || ''),
        type: cue.type === 'instrument' ? 'instrument' : 'lyric',
        lowConfidence: cue.lowConfidence === true,
        repeated: cue.repeated === true,
        sourceStart: round3(overlapStart),
        sourceEnd: round3(overlapEnd),
        windowIndex,
      });
      placed = true;
    }

    if (!placed) {
      dropped.push({
        start: round3(cueStart),
        end: round3(cueEnd),
        text: String(cue.text || ''),
        type: cue.type === 'instrument' ? 'instrument' : 'lyric',
        reason: 'outside_used_windows',
      });
    }
  }

  // Stable sort: by timeline start, then window order for duplicated cues.
  result.sort((a, b) => a.start - b.start || a.windowIndex - b.windowIndex);
  return { cues: result, dropped };
}

/** Convenience: total timeline span covered by the windows. */
export function windowsTimelineSpan(windows: AudioWindow[]): { start: number; end: number } {
  const list = Array.isArray(windows) ? windows : [];
  if (list.length === 0) return { start: 0, end: 0 };
  const start = list[0].timelineStart;
  const end = list.reduce((acc, window) => Math.max(acc, windowTimelineEnd(window)), 0);
  return { start: round3(start), end: round3(end) };
}
