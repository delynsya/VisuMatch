import { AppError } from '../utils/errors.js';
import { config } from '../config/env.js';

/**
 * Audio windows are the parts of the source song that are still used on the
 * timeline after trimming / splitting / moving. The client derives them from
 * the audio clips and sends them with a Generate request; the backend validates
 * them (never trusting the client for anything but the requested ranges) and
 * maps source-time segments onto timeline time.
 */
export interface AudioWindow {
  /** Seconds into the source audio file where this window starts. */
  sourceStart: number;
  /** Seconds into the source audio file where this window ends. */
  sourceEnd: number;
  /** Seconds on the timeline where this window is placed. */
  timelineStart: number;
}

export interface ValidatedAudioWindows {
  windows: AudioWindow[];
  /** True when at least one window had to be clamped to the media duration. */
  clamped: boolean;
  timelineStart: number;
  timelineEnd: number;
}

export interface PlannedPiece {
  /** Timeline start/end (what the timeline stores). */
  start: number;
  end: number;
  /** Source start/end (used to map back to the audio file). */
  sourceStart: number;
  sourceEnd: number;
  windowIndex: number;
  search_query: string;
  keywords: string[];
  mood: string;
  reason: string;
}

const MIN_WINDOW_SEC = 0.1;
const MIN_PIECE_SEC = 0.5;
const OVERLAP_EPSILON = 0.05;
const TIME_EPSILON = 1e-6;

function finiteNumber(value: unknown): number | null {
  const num = Number(value);
  return Number.isFinite(num) ? num : null;
}

function round3(value: number): number {
  return Math.round(value * 1000) / 1000;
}

export function windowDuration(window: AudioWindow): number {
  return Math.max(0, window.sourceEnd - window.sourceStart);
}

export function windowTimelineEnd(window: AudioWindow): number {
  return window.timelineStart + windowDuration(window);
}

/**
 * Accept either a JSON string (multipart form field) or an already-parsed
 * array (JSON body). Returns null when nothing usable was provided.
 */
export function parseAudioWindows(raw: unknown): unknown[] | null {
  if (raw === undefined || raw === null || raw === '') return null;
  if (Array.isArray(raw)) return raw;
  if (typeof raw === 'string') {
    const text = raw.trim();
    if (!text) return null;
    try {
      const parsed = JSON.parse(text);
      return Array.isArray(parsed) ? parsed : null;
    } catch {
      throw new AppError(422, 'INVALID_AUDIO_WINDOWS', 'Format audioWindows bukan JSON yang valid.');
    }
  }
  return null;
}

/**
 * Validate and clamp windows against the real media duration. Rejects invalid,
 * inverted, too-short, too-many or overlapping windows with a clear message.
 * `mediaDuration` must come from the database, never from the client.
 */
export function validateAudioWindows(raw: unknown, mediaDuration: number): ValidatedAudioWindows {
  const items = parseAudioWindows(raw);
  if (!items || items.length === 0) {
    throw new AppError(422, 'INVALID_AUDIO_WINDOWS', 'Daftar jendela audio kosong.');
  }

  const maxCount = Math.max(1, Number(config.audioWindowsMaxCount) || 50);
  if (items.length > maxCount) {
    throw new AppError(
      422,
      'TOO_MANY_AUDIO_WINDOWS',
      `Jumlah jendela audio melebihi batas (${items.length} > ${maxCount}).`,
    );
  }

  const duration = Number(mediaDuration);
  if (!Number.isFinite(duration) || duration <= 0) {
    throw new AppError(422, 'INVALID_MEDIA_DURATION', 'Durasi media sumber tidak valid.');
  }

  let clamped = false;
  const windows: AudioWindow[] = [];

  for (const item of items) {
    const sourceStart = finiteNumber((item as any)?.sourceStart ?? (item as any)?.source_start);
    const sourceEnd = finiteNumber((item as any)?.sourceEnd ?? (item as any)?.source_end);
    const timelineStart = finiteNumber((item as any)?.timelineStart ?? (item as any)?.timeline_start);

    if (sourceStart === null || sourceEnd === null || timelineStart === null) {
      throw new AppError(
        422,
        'INVALID_AUDIO_WINDOWS',
        'Setiap jendela audio harus punya sourceStart, sourceEnd, dan timelineStart berupa angka.',
      );
    }
    if (sourceStart < 0 || timelineStart < 0) {
      throw new AppError(422, 'INVALID_AUDIO_WINDOWS', 'Posisi jendela audio tidak boleh negatif.');
    }
    if (sourceEnd <= sourceStart) {
      throw new AppError(
        422,
        'INVALID_AUDIO_WINDOWS',
        `Jendela audio terbalik atau kosong (${round3(sourceStart)}–${round3(sourceEnd)}).`,
      );
    }

    // Drop parts outside the source file, then clamp to its real duration.
    let start = sourceStart;
    let end = sourceEnd;
    if (start >= duration) continue;
    if (end > duration) {
      end = duration;
      clamped = true;
    }
    if (end - start < MIN_WINDOW_SEC) continue;

    windows.push({
      sourceStart: round3(start),
      sourceEnd: round3(end),
      timelineStart: round3(timelineStart),
    });
  }

  if (windows.length === 0) {
    throw new AppError(
      422,
      'INVALID_AUDIO_WINDOWS',
      'Tidak ada jendela audio yang berada di dalam durasi file sumber.',
    );
  }

  windows.sort((a, b) => a.timelineStart - b.timelineStart || a.sourceStart - b.sourceStart);

  // Overlapping audio clips on the timeline have no single "used part" order,
  // so generation is rejected with an actionable message instead of guessing.
  for (let index = 1; index < windows.length; index += 1) {
    const previous = windows[index - 1];
    const current = windows[index];
    const previousEnd = windowTimelineEnd(previous);
    if (previousEnd - current.timelineStart > OVERLAP_EPSILON) {
      throw new AppError(
        422,
        'AUDIO_WINDOWS_OVERLAP',
        `Klip audio bertumpuk di timeline (${round3(current.timelineStart)} dtk berada di dalam klip sebelumnya yang berakhir ${round3(previousEnd)} dtk). Rapikan posisi klip audio terlebih dahulu.`,
      );
    }
  }

  return {
    windows,
    clamped,
    timelineStart: windows[0].timelineStart,
    timelineEnd: windows.reduce((acc, window) => Math.max(acc, windowTimelineEnd(window)), 0),
  };
}

export function usedAudioDuration(windows: AudioWindow[]): number {
  return round3(windows.reduce((acc, window) => acc + windowDuration(window), 0));
}

/**
 * Keep only the transcript text that lives inside the used source windows.
 * The same source segment used twice on the timeline is counted once, because
 * keywords/mood describe the content, not how often it is repeated.
 */
export function filterTranscriptToWindows(
  segments: { start: number; end: number; text: string }[],
  windows: AudioWindow[],
): { text: string; usedSegments: number } {
  if (!Array.isArray(segments) || segments.length === 0 || windows.length === 0) {
    return { text: '', usedSegments: 0 };
  }

  const used = new Set<number>();
  for (let index = 0; index < segments.length; index += 1) {
    const segment = segments[index];
    const start = finiteNumber(segment?.start);
    const end = finiteNumber(segment?.end);
    if (start === null || end === null || end <= start) continue;
    for (const window of windows) {
      const overlapStart = Math.max(start, window.sourceStart);
      const overlapEnd = Math.min(end, window.sourceEnd);
      if (overlapEnd - overlapStart > MIN_WINDOW_SEC) {
        used.add(index);
        break;
      }
    }
  }

  const text = [...used]
    .sort((a, b) => a - b)
    .map((index) => String(segments[index].text || '').trim())
    .filter(Boolean)
    .join(' ')
    .trim();

  return { text, usedSegments: used.size };
}

/**
 * Intersect a timeline-coordinate B-Roll plan with the used audio windows.
 * Segments that only partially overlap a window are clipped to it, and the
 * discarded parts are never used. A single plan segment that spans two windows
 * (separated by a gap) becomes two pieces, each with its own source range.
 */
export function intersectPlanWithWindows(
  plan: {
    start: number;
    end: number;
    search_query: string;
    keywords?: string[];
    mood?: string;
    reason?: string;
  }[],
  windows: AudioWindow[],
): PlannedPiece[] {
  if (!Array.isArray(plan) || plan.length === 0 || windows.length === 0) return [];

  const pieces: PlannedPiece[] = [];
  for (const item of plan) {
    const planStart = Number(item.start);
    const planEnd = Number(item.end);
    if (!Number.isFinite(planStart) || !Number.isFinite(planEnd) || planEnd <= planStart) continue;

    for (let windowIndex = 0; windowIndex < windows.length; windowIndex += 1) {
      const window = windows[windowIndex];
      const windowEnd = windowTimelineEnd(window);
      const start = Math.max(planStart, window.timelineStart);
      const end = Math.min(planEnd, windowEnd);
      if (end - start < MIN_PIECE_SEC - TIME_EPSILON) continue;

      const offset = start - window.timelineStart;
      pieces.push({
        start: round3(start),
        end: round3(end),
        sourceStart: round3(window.sourceStart + offset),
        sourceEnd: round3(window.sourceStart + offset + (end - start)),
        windowIndex,
        search_query: item.search_query,
        keywords: Array.isArray(item.keywords) ? item.keywords : [],
        mood: item.mood || 'neutral',
        reason: item.reason || 'Window plan',
      });
    }
  }

  return pieces.sort((a, b) => a.start - b.start);
}
