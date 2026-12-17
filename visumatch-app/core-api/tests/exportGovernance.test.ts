import { describe, it, expect, vi } from 'vitest';

const mockConfig = vi.hoisted(() => ({
  storageRoot: process.cwd(),
  exportRetentionHours: 6,
  exportMaxDurationSec: 60,
  exportDefaultResolution: '720p',
  exportMaxResolution: '720p',
  exportMaxClips: 3,
  exportMaxLayers: 2,
  exportMaxTextClips: 2,
  exportThreads: 2,
  exportPreset: 'veryfast',
  exportTimeoutMs: 1000,
  heavyQueueMaxLength: 5,
}));

vi.mock('../src/config/env.js', () => ({ config: mockConfig }));

import {
  evaluateExportLimits,
  guardExportResolution,
  estimateExportMs,
  getExportLimits,
  type ExportProjectStats,
} from '../src/services/exportService.js';
import {
  composeLowPriorityCommand,
  type LowPriorityOptions,
} from '../src/utils/ffmpeg.js';

const within: ExportProjectStats = {
  durationSec: 30,
  clipCount: 2,
  layerCount: 2,
  textClipCount: 1,
};

describe('Export request limits', () => {
  it('accepts a project within every configured limit', () => {
    expect(evaluateExportLimits(within, getExportLimits())).toEqual([]);
  });

  it('rejects a project that is too long, too heavy, or has too many texts', () => {
    const violations = evaluateExportLimits(
      { durationSec: 61, clipCount: 4, layerCount: 3, textClipCount: 3 },
      getExportLimits(),
    );
    expect(violations).toHaveLength(4);
    expect(violations.join(' ')).toContain('Durasi proyek');
    expect(violations.join(' ')).toContain('Jumlah klip');
    expect(violations.join(' ')).toContain('Jumlah layer');
    expect(violations.join(' ')).toContain('Jumlah teks');
  });

  it('defaults to 720p and downgrades 1080p when the server cap is 720p', () => {
    const limits = getExportLimits();
    expect(limits.defaultResolution).toBe('720p');
    expect(guardExportResolution('720p', limits)).toEqual({
      resolution: '720p',
      adjusted: false,
    });
    expect(guardExportResolution('1080p', limits)).toEqual({
      resolution: '720p',
      adjusted: true,
    });
  });

  it('estimates export time with a sensible minimum', () => {
    expect(estimateExportMs(10)).toBe(30_000);
    expect(estimateExportMs(60)).toBe(150_000);
  });
});

describe('Low-priority FFmpeg wrapper', () => {
  const base: LowPriorityOptions = {
    platform: 'linux',
    enabled: true,
    niceLevel: 10,
    ioniceClass: 2,
    ioniceLevel: 7,
    systemdScope: true,
    memoryMax: '1G',
    cpuQuota: '150%',
    availability: { nice: true, ionice: true, systemdRun: true },
  };

  it('uses the plain command on Windows', () => {
    const resolved = composeLowPriorityCommand('ffmpeg.exe', ['-i', 'in.mp4'], {
      ...base,
      platform: 'win32',
    });
    expect(resolved.command).toBe('ffmpeg.exe');
    expect(resolved.args).toEqual(['-i', 'in.mp4']);
    expect(resolved.wrapper).toBeNull();
  });

  it('wraps FFmpeg with nice/ionice and a systemd scope when available', () => {
    const resolved = composeLowPriorityCommand('ffmpeg', ['-i', 'in.mp4'], base);
    expect(resolved.command).toBe('systemd-run');
    expect(resolved.wrapper).toBe('systemd-run');
    expect(resolved.args).toContain('MemoryMax=1G');
    expect(resolved.args).toContain('CPUQuota=150%');
    expect(resolved.args).toContain('nice');
    expect(resolved.args).toContain('ionice');
    expect(resolved.args.slice(-3)).toEqual(['ffmpeg', '-i', 'in.mp4']);
  });

  it('falls back to the plain command when no wrapper is available', () => {
    const resolved = composeLowPriorityCommand('ffmpeg', ['-i', 'in.mp4'], {
      ...base,
      availability: { nice: false, ionice: false, systemdRun: false },
    });
    expect(resolved.command).toBe('ffmpeg');
    expect(resolved.args).toEqual(['-i', 'in.mp4']);
    expect(resolved.wrapper).toBeNull();
  });

  it('builds a literal argv list and sanitizes dangerous config values (no shell)', () => {
    const dangerous = '; rm -rf / && $(touch /tmp/pwned)';
    const resolved = composeLowPriorityCommand(
      `ffmpeg${dangerous}`,
      ['-i', `input${dangerous}`, `output${dangerous}.mp4`],
      {
        ...base,
        niceLevel: Number.NaN,
        ioniceClass: Number.NaN,
        ioniceLevel: Number.NaN,
        memoryMax: `1G${dangerous}`,
        cpuQuota: `150%${dangerous}`,
      },
    );

    // The command is still an executable plus an argument array, never a shell line.
    expect(resolved.command).toBe('systemd-run');
    expect(Array.isArray(resolved.args)).toBe(true);
    expect(resolved.args.every((arg) => typeof arg === 'string')).toBe(true);

    // Dangerous config values are rejected, not interpolated into the wrapper.
    expect(resolved.args).toContain('MemoryMax=1500M');
    expect(resolved.args).toContain('CPUQuota=100%');
    expect(resolved.args.join(' ')).not.toContain('MemoryMax=1G;');
    expect(resolved.args.join(' ')).not.toContain('CPUQuota=150%;');

    // The FFmpeg path and user arguments stay as single argv entries.
    expect(resolved.args).toContain(`ffmpeg${dangerous}`);
    expect(resolved.args).toContain(`input${dangerous}`);
    expect(resolved.args).toContain(`output${dangerous}.mp4`);
    expect(resolved.args.filter((arg) => arg === ';')).toHaveLength(0);
    expect(resolved.args).toContain('nice');
    expect(resolved.args).toContain('ionice');
  });
});