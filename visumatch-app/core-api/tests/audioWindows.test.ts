import { describe, it, expect, vi } from 'vitest';

vi.mock('../src/config/env.js', () => ({
  config: {
    audioWindowsMaxCount: 50,
    transcribeEstimateFactor: 0.8,
  },
}));

import {
  validateAudioWindows,
  filterTranscriptToWindows,
  intersectPlanWithWindows,
  usedAudioDuration,
  windowTimelineEnd,
} from '../src/services/audioWindows.js';
import { AppError } from '../src/utils/errors.js';

const expectAppError = (fn: () => unknown, code: string) => {
  try {
    fn();
    throw new Error('expected AppError');
  } catch (err) {
    expect(err).toBeInstanceOf(AppError);
    expect((err as AppError).code).toBe(code);
  }
};

describe('validateAudioWindows', () => {
  it('accepts valid windows and sorts them by timeline position', () => {
    const result = validateAudioWindows(
      [
        { sourceStart: 20, sourceEnd: 30, timelineStart: 40 },
        { sourceStart: 0, sourceEnd: 10, timelineStart: 0 },
      ],
      60,
    );
    expect(result.windows.map((w) => w.timelineStart)).toEqual([0, 40]);
    expect(result.timelineStart).toBe(0);
    expect(result.timelineEnd).toBe(50);
    expect(result.clamped).toBe(false);
  });

  it('clamps source ranges to the real media duration', () => {
    const result = validateAudioWindows(
      [{ sourceStart: 50, sourceEnd: 200, timelineStart: 0 }],
      60,
    );
    expect(result.windows[0].sourceEnd).toBe(60);
    expect(result.clamped).toBe(true);
  });

  it('parses a JSON string (multipart form field)', () => {
    const result = validateAudioWindows(
      JSON.stringify([{ sourceStart: 0, sourceEnd: 5, timelineStart: 0 }]),
      60,
    );
    expect(result.windows).toHaveLength(1);
  });

  it('rejects inverted or non-numeric windows', () => {
    expectAppError(
      () => validateAudioWindows([{ sourceStart: 10, sourceEnd: 5, timelineStart: 0 }], 60),
      'INVALID_AUDIO_WINDOWS',
    );
    expectAppError(
      () => validateAudioWindows([{ sourceStart: 'x', sourceEnd: 5, timelineStart: 0 }], 60),
      'INVALID_AUDIO_WINDOWS',
    );
  });

  it('rejects negative timeline positions', () => {
    expectAppError(
      () => validateAudioWindows([{ sourceStart: 0, sourceEnd: 5, timelineStart: -1 }], 60),
      'INVALID_AUDIO_WINDOWS',
    );
  });

  it('rejects overlapping windows with a clear code', () => {
    expectAppError(
      () =>
        validateAudioWindows(
          [
            { sourceStart: 0, sourceEnd: 10, timelineStart: 0 },
            { sourceStart: 20, sourceEnd: 30, timelineStart: 5 },
          ],
          60,
        ),
      'AUDIO_WINDOWS_OVERLAP',
    );
  });

  it('allows adjacent windows (no overlap)', () => {
    const result = validateAudioWindows(
      [
        { sourceStart: 0, sourceEnd: 10, timelineStart: 0 },
        { sourceStart: 10, sourceEnd: 20, timelineStart: 10 },
      ],
      60,
    );
    expect(result.windows).toHaveLength(2);
  });

  it('rejects more windows than the configured cap', () => {
    const many = Array.from({ length: 51 }, (_, index) => ({
      sourceStart: index * 2,
      sourceEnd: index * 2 + 1,
      timelineStart: index * 2,
    }));
    expectAppError(() => validateAudioWindows(many, 200), 'TOO_MANY_AUDIO_WINDOWS');
  });

  it('rejects an empty list and out-of-range windows', () => {
    expectAppError(() => validateAudioWindows([], 60), 'INVALID_AUDIO_WINDOWS');
    expectAppError(
      () => validateAudioWindows([{ sourceStart: 100, sourceEnd: 120, timelineStart: 0 }], 60),
      'INVALID_AUDIO_WINDOWS',
    );
  });

  it('rejects an invalid media duration', () => {
    expectAppError(
      () => validateAudioWindows([{ sourceStart: 0, sourceEnd: 5, timelineStart: 0 }], 0),
      'INVALID_MEDIA_DURATION',
    );
  });
});

describe('filterTranscriptToWindows', () => {
  const segments = [
    { start: 0, end: 5, text: 'first line' },
    { start: 5, end: 10, text: 'second line' },
    { start: 10, end: 15, text: 'dropped line' },
  ];

  it('keeps only segments inside the used source windows', () => {
    const result = filterTranscriptToWindows(segments, [
      { sourceStart: 0, sourceEnd: 9, timelineStart: 0 },
    ]);
    expect(result.text).toBe('first line second line');
    expect(result.usedSegments).toBe(2);
  });

  it('clips partial segments but still counts them once', () => {
    const result = filterTranscriptToWindows(segments, [
      { sourceStart: 4, sourceEnd: 12, timelineStart: 0 },
    ]);
    expect(result.text).toContain('first line');
    expect(result.text).toContain('dropped line');
  });

  it('counts a source segment once even if it appears in two windows', () => {
    const result = filterTranscriptToWindows(segments, [
      { sourceStart: 0, sourceEnd: 5, timelineStart: 0 },
      { sourceStart: 0, sourceEnd: 5, timelineStart: 30 },
    ]);
    expect(result.usedSegments).toBe(1);
    expect(result.text).toBe('first line');
  });

  it('returns empty text when nothing is used', () => {
    const result = filterTranscriptToWindows(segments, [
      { sourceStart: 20, sourceEnd: 25, timelineStart: 0 },
    ]);
    expect(result.text).toBe('');
    expect(result.usedSegments).toBe(0);
  });
});

describe('intersectPlanWithWindows', () => {
  const plan = [
    {
      start: 0,
      end: 10,
      search_query: 'city night',
      keywords: ['city'],
      mood: 'dark',
      reason: 'test',
    },
  ];

  it('maps a plan segment onto timeline time and source time', () => {
    const pieces = intersectPlanWithWindows(plan, [
      { sourceStart: 100, sourceEnd: 120, timelineStart: 0 },
    ]);
    expect(pieces).toHaveLength(1);
    expect(pieces[0]).toMatchObject({
      start: 0,
      end: 10,
      sourceStart: 100,
      sourceEnd: 110,
      windowIndex: 0,
    });
  });

  it('splits a plan segment that spans a gap into one piece per window', () => {
    const pieces = intersectPlanWithWindows(plan, [
      { sourceStart: 0, sourceEnd: 4, timelineStart: 0 },
      { sourceStart: 50, sourceEnd: 60, timelineStart: 6 },
    ]);
    // First window covers plan 0..4; second covers plan 6..10.
    expect(pieces).toHaveLength(2);
    expect(pieces[0]).toMatchObject({ start: 0, end: 4, sourceStart: 0, sourceEnd: 4 });
    expect(pieces[1]).toMatchObject({ start: 6, end: 10, sourceStart: 50, sourceEnd: 54 });
  });

  it('clips a partially covered segment to the window edge', () => {
    const pieces = intersectPlanWithWindows(plan, [
      { sourceStart: 0, sourceEnd: 6, timelineStart: 2 },
    ]);
    expect(pieces).toHaveLength(1);
    expect(pieces[0]).toMatchObject({ start: 2, end: 8, sourceStart: 0, sourceEnd: 6 });
  });

  it('drops pieces shorter than half a second', () => {
    const pieces = intersectPlanWithWindows(plan, [
      { sourceStart: 0, sourceEnd: 10, timelineStart: 0 },
      { sourceStart: 50, sourceEnd: 60, timelineStart: 9.8 },
    ]);
    expect(pieces).toHaveLength(1);
    expect(pieces[0].windowIndex).toBe(0);
  });

  it('reports the used audio duration and window end', () => {
    const windows = [
      { sourceStart: 0, sourceEnd: 10, timelineStart: 0 },
      { sourceStart: 5, sourceEnd: 12, timelineStart: 20 },
    ];
    expect(usedAudioDuration(windows)).toBe(17);
    expect(windowTimelineEnd(windows[1])).toBe(27);
  });
});
