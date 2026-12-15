import { describe, it, expect } from 'vitest';
import { estimateTempoFromPcm, preferredClipDuration } from '../src/services/audioTempo.js';

const SAMPLE_RATE = 8000;

function clickTrack(bpm: number, seconds = 20): Int16Array {
  const total = seconds * SAMPLE_RATE;
  const samples = new Int16Array(total);
  const interval = Math.round((60 / bpm) * SAMPLE_RATE);
  for (let pos = 0; pos < total; pos += interval) {
    for (let i = 0; i < 200 && pos + i < total; i += 1) {
      samples[pos + i] = Math.round(20000 * Math.exp(-i / 40));
    }
  }
  return samples;
}

describe('B2 tempo/energy from audio', () => {
  it('estimates a ~120 BPM pulse track', () => {
    const result = estimateTempoFromPcm(clickTrack(120));
    expect(result).not.toBeNull();
    expect(result!.bpm).toBeGreaterThan(110);
    expect(result!.bpm).toBeLessThan(130);
    expect(result!.energy).toBeGreaterThan(0);
    expect(result!.source).toBe('ffmpeg');
  });

  it('estimates a slower ~80 BPM pulse track', () => {
    const result = estimateTempoFromPcm(clickTrack(80));
    expect(result).not.toBeNull();
    expect(result!.bpm).toBeGreaterThan(70);
    expect(result!.bpm).toBeLessThan(90);
  });

  it('returns null for silence or too little audio', () => {
    expect(estimateTempoFromPcm(new Int16Array(SAMPLE_RATE))).toBeNull();
    expect(estimateTempoFromPcm(new Int16Array(100))).toBeNull();
  });
});

describe('B2 tempo-based clip duration', () => {
  it('uses shorter cuts for fast, energetic songs', () => {
    const duration = preferredClipDuration(
      { bpm: 160, energy: 0.9, confidence: 0.8, source: 'ffmpeg' },
      100,
      3,
      6,
    );
    expect(duration).toBe(3);
  });

  it('uses longer cuts for slow, calm songs', () => {
    const duration = preferredClipDuration(
      { bpm: 70, energy: 0.2, confidence: 0.8, source: 'ffmpeg' },
      100,
      3,
      6,
    );
    expect(duration).toBe(6);
  });

  it('returns null when no tempo is available and no fallback BPM is usable', () => {
    expect(preferredClipDuration(null, 0, 3, 6)).toBeNull();
  });
});
