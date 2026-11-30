import { describe, it, expect } from 'vitest';
import {
  buildAssContent,
  dimensionsFor,
  ratioFromProjectResolution,
  sanitizeExportFileName,
} from '../src/services/exportService.js';

describe('Export helpers', () => {
  it('maps project resolution to the existing UI ratio', () => {
    expect(ratioFromProjectResolution('1080p')).toBe('16:9');
    expect(ratioFromProjectResolution('720p')).toBe('9:16');
    expect(ratioFromProjectResolution('1:1')).toBe('1:1');
    expect(ratioFromProjectResolution(null)).toBe('16:9');
  });

  it('computes output dimensions for every ratio and resolution', () => {
    expect(dimensionsFor('16:9', '720p')).toEqual({ width: 1280, height: 720 });
    expect(dimensionsFor('16:9', '1080p')).toEqual({ width: 1920, height: 1080 });
    expect(dimensionsFor('9:16', '720p')).toEqual({ width: 720, height: 1280 });
    expect(dimensionsFor('9:16', '1080p')).toEqual({ width: 1080, height: 1920 });
    expect(dimensionsFor('1:1', '720p')).toEqual({ width: 720, height: 720 });
    expect(dimensionsFor('1:1', '1080p')).toEqual({ width: 1080, height: 1080 });
  });

  it('sanitizes file names and always appends .mp4', () => {
    expect(sanitizeExportFileName('My Video?.mp4', 'fallback')).toBe('My Video_.mp4');
    expect(sanitizeExportFileName('../../evil', 'fallback')).toBe('.._.._evil.mp4');
    expect(sanitizeExportFileName('   ', 'fallback name')).toBe('fallback name.mp4');
  });

  it('builds ASS text and watermark events', () => {
    const content = buildAssContent({
      width: 1280,
      height: 720,
      totalDuration: 10,
      textClips: [
        {
          text: 'Halo dunia',
          start: 1,
          end: 3,
          x: 50,
          y: 80,
          fontSize: 5,
          color: '#FFFFFF',
          bold: true,
          background: true,
          backgroundColor: '#000000',
          backgroundOpacity: 0.5,
          fadeIn: 0.2,
          fadeOut: 0.2,
        },
      ],
      watermark: { text: 'VisuMatch', fontSize: 24, margin: 20, alpha: 0.5 },
    });

    expect(content).toContain('PlayResX: 1280');
    expect(content).toContain('Dialogue: 0,0:00:01.00,0:00:03.00');
    expect(content).toContain('Halo dunia');
    expect(content).toContain('VisuMatch');
    expect(content).toContain('\\fad(200,200)');
  });
});
