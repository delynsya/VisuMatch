import { describe, it, expect } from 'vitest';
import { mapCuesToTimeline, windowsTimelineSpan } from '../src/services/subtitleTimeline.js';

const cue = (start: number, end: number, text: string) => ({
  start,
  end,
  text,
  type: 'lyric' as const,
});

describe('mapCuesToTimeline', () => {
  it('trims the intro: cues before the used window are dropped', () => {
    // Intro 0-28 is trimmed away; used source 28-60 sits at timeline 0.
    const result = mapCuesToTimeline(
      [cue(0, 10, 'intro'), cue(30, 34, 'after trim')],
      [{ sourceStart: 28, sourceEnd: 60, timelineStart: 0 }],
    );
    expect(result.cues.map((c) => c.text)).toEqual(['after trim']);
    expect(result.cues[0].start).toBeCloseTo(2, 3); // 30 - 28
    expect(result.cues[0].end).toBeCloseTo(6, 3);
    expect(result.dropped.map((c) => c.text)).toEqual(['intro']);
  });

  it('clamps a cue that straddles the window start', () => {
    const result = mapCuesToTimeline(
      [cue(26, 32, 'straddle')],
      [{ sourceStart: 28, sourceEnd: 60, timelineStart: 5 }],
    );
    expect(result.cues).toHaveLength(1);
    expect(result.cues[0].start).toBeCloseTo(5, 3); // clamped to 28 -> timeline 5
    expect(result.cues[0].end).toBeCloseTo(9, 3); // source 32 -> 5 + (32-28)
    expect(result.cues[0].sourceStart).toBe(28);
    expect(result.cues[0].sourceEnd).toBe(32);
  });

  it('maps a mid-song split to the second clip timeline position', () => {
    // Song split at 30: part 0-30 at 0, part 30-60 at 40.
    const windows = [
      { sourceStart: 0, sourceEnd: 30, timelineStart: 0 },
      { sourceStart: 30, sourceEnd: 60, timelineStart: 40 },
    ];
    const result = mapCuesToTimeline([cue(34, 38, 'second half')], windows);
    expect(result.cues).toHaveLength(1);
    expect(result.cues[0].start).toBeCloseTo(44, 3); // 40 + (34-30)
    expect(result.cues[0].end).toBeCloseTo(48, 3);
  });

  it('duplicates a cue that falls in two used windows', () => {
    const windows = [
      { sourceStart: 0, sourceEnd: 30, timelineStart: 0 },
      { sourceStart: 30, sourceEnd: 60, timelineStart: 40 },
    ];
    // Source 28-32 spans the split point: it appears at the end of the first
    // clip and the start of the second clip.
    const result = mapCuesToTimeline([cue(28, 32, 'span')], windows);
    expect(result.cues).toHaveLength(2);
    expect(result.cues[0].start).toBeCloseTo(28, 3);
    expect(result.cues[0].end).toBeCloseTo(30, 3);
    expect(result.cues[1].start).toBeCloseTo(40, 3);
    expect(result.cues[1].end).toBeCloseTo(42, 3);
    expect(result.cues[0].windowIndex).toBe(0);
    expect(result.cues[1].windowIndex).toBe(1);
  });

  it('handles a moved clip (gap between clips) without shifting the wrong cue', () => {
    // Part 1 at timeline 0, part 2 shifted to timeline 100.
    const windows = [
      { sourceStart: 0, sourceEnd: 20, timelineStart: 0 },
      { sourceStart: 20, sourceEnd: 40, timelineStart: 100 },
    ];
    const result = mapCuesToTimeline(
      [cue(5, 9, 'first'), cue(25, 29, 'second')],
      windows,
    );
    expect(result.cues.find((c) => c.text === 'first')?.start).toBeCloseTo(5, 3);
    expect(result.cues.find((c) => c.text === 'second')?.start).toBeCloseTo(105, 3);
  });

  it('drops a cue that only covers an unused gap', () => {
    const windows = [
      { sourceStart: 0, sourceEnd: 10, timelineStart: 0 },
      { sourceStart: 50, sourceEnd: 60, timelineStart: 100 },
    ];
    const result = mapCuesToTimeline([cue(20, 25, 'gap')], windows);
    expect(result.cues).toHaveLength(0);
    expect(result.dropped[0].text).toBe('gap');
    expect(result.dropped[0].reason).toBe('outside_used_windows');
  });

  it('falls back to identity mapping when there are no windows', () => {
    const result = mapCuesToTimeline([cue(3, 6, 'legacy')], []);
    expect(result.cues).toHaveLength(1);
    expect(result.cues[0].start).toBe(3);
    expect(result.cues[0].end).toBe(6);
  });

  it('reports the windows timeline span', () => {
    const span = windowsTimelineSpan([
      { sourceStart: 0, sourceEnd: 10, timelineStart: 0 },
      { sourceStart: 20, sourceEnd: 30, timelineStart: 100 },
    ]);
    expect(span.start).toBe(0);
    expect(span.end).toBe(110);
  });
});
