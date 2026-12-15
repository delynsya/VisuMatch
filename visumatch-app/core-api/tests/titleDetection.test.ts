import { describe, it, expect } from 'vitest';
import { cleanTitleFromFilename, isGarbageTitle } from '../src/services/titleDetection.js';

describe('B3 title detection from file names', () => {
  it('keeps a real title and strips noise, brackets and extensions', () => {
    expect(cleanTitleFromFilename('Hindia_-_everything_u_are__Official_Music_Video_.mp3')).toBe(
      'Hindia everything u are',
    );
    expect(cleanTitleFromFilename('Ocean Waves (Official Audio).mp3')).toBe('Ocean Waves');
    expect(cleanTitleFromFilename('Mr.Brightside.mp3')).toBe('Mr Brightside');
    expect(cleanTitleFromFilename('123 Tokyo Drift.mp3')).toBe('Tokyo Drift');
  });

  it('rejects garbage file names', () => {
    expect(cleanTitleFromFilename('audio_final_v2.mp3')).toBe('');
    expect(cleanTitleFromFilename('recording_001.wav')).toBe('');
    expect(cleanTitleFromFilename('mixdown_v3.mp3')).toBe('');
    expect(cleanTitleFromFilename('song 84923 final.mp3')).toBe('');
    expect(cleanTitleFromFilename('track_2024_1080p.mp4')).toBe('');
    expect(cleanTitleFromFilename('untitled.mp3')).toBe('');
    expect(cleanTitleFromFilename('a3f9c2.mp3')).toBe('');
  });

  it('rejects empty and generic titles', () => {
    expect(isGarbageTitle('')).toBe(true);
    expect(isGarbageTitle('Untitled')).toBe(true);
    expect(isGarbageTitle('audio final')).toBe(true);
    expect(isGarbageTitle('Tokyo Drift')).toBe(false);
  });
});
