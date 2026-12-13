import { describe, it, expect, beforeEach, vi } from 'vitest';

const mocks = vi.hoisted(() => ({
  startTranscribeJob: vi.fn(),
  getTranscribeJob: vi.fn(),
  cancelTranscribeJob: vi.fn(),
  getWhisperModel: vi.fn(),
  getWhisperInfo: vi.fn(),
  transcribe: vi.fn(),
}));

const mockConfig = vi.hoisted(() => ({
  mockAi: false,
  brollTranscribeTimeoutMinMs: 180000,
  brollTranscribeTimeoutFactor: 8,
  transcribeCacheTtlMs: 86400000,
  storageRoot: process.cwd(),
}));

vi.mock('../src/config/env.js', () => ({ config: mockConfig }));
vi.mock('../src/integrations/aiClient.js', () => ({
  aiClient: {
    startTranscribeJob: mocks.startTranscribeJob,
    getTranscribeJob: mocks.getTranscribeJob,
    cancelTranscribeJob: mocks.cancelTranscribeJob,
    getWhisperModel: mocks.getWhisperModel,
    getWhisperInfo: mocks.getWhisperInfo,
    transcribe: mocks.transcribe,
  },
}));

import {
  computeTranscribeTimeoutMs,
  clearTranscriptionCache,
  transcribeWithProgress,
  TranscriptionCancelledError,
  TranscriptionTimeoutError,
} from '../src/services/transcriptionService.js';

const transcript = {
  duration: 200,
  language: 'id',
  segments: [{ start: 0, end: 5, text: 'halo dunia' }],
};

describe('Transcription timeout scales with audio duration', () => {
  it('uses the minimum for short audio', () => {
    expect(computeTranscribeTimeoutMs(10)).toBe(180000);
    expect(computeTranscribeTimeoutMs(0)).toBe(180000);
  });

  it('scales above the old fixed 5-minute cap for long audio', () => {
    // 200s * 8 = 1,600,000 ms > 300,000 ms (the old fixed cap).
    expect(computeTranscribeTimeoutMs(200)).toBe(1600000);
    expect(computeTranscribeTimeoutMs(200)).toBeGreaterThan(300000);
  });
});

describe('Transcription cache', () => {
  beforeEach(() => {
    clearTranscriptionCache();
    vi.clearAllMocks();
    mockConfig.mockAi = false;
    mocks.getWhisperModel.mockResolvedValue('base');
    mocks.getWhisperInfo.mockResolvedValue({ model: 'base', computeType: 'default', wordTimestamps: true });
    mocks.startTranscribeJob.mockResolvedValue('job-1');
    mocks.cancelTranscribeJob.mockResolvedValue(undefined);
    mocks.getTranscribeJob.mockResolvedValue({
      job_id: 'job-1',
      status: 'done',
      stage: 'Selesai',
      progress: 100,
      eta_seconds: 0,
      result: transcript,
    });
  });

  it('reuses the cached result for the same audio/language/model', async () => {
    const params = {
      mediaId: 31,
      relativeFilePath: 'audio/song.mp3',
      language: 'id',
      durationSec: 200,
    };
    const first = await transcribeWithProgress(params);
    expect(first.segments[0].text).toBe('halo dunia');
    expect(mocks.startTranscribeJob).toHaveBeenCalledTimes(1);

    const second = await transcribeWithProgress(params);
    expect(second.segments[0].text).toBe('halo dunia');
    // Cache hit: no new ai-service job.
    expect(mocks.startTranscribeJob).toHaveBeenCalledTimes(1);
  });

  it('lets a forced-language request reuse an auto-detect result for the same audio', async () => {
    // Auto-subtitle ran with language "auto"; Whisper detected "id".
    await transcribeWithProgress({
      mediaId: 42,
      relativeFilePath: 'audio/mixed.mp3',
      language: '',
      durationSec: 200,
    });
    expect(mocks.startTranscribeJob).toHaveBeenCalledTimes(1);

    // B-roll then forces "id" on the same audio: the detected-language alias
    // must return the cached result instead of transcribing again.
    const reused = await transcribeWithProgress({
      mediaId: 42,
      relativeFilePath: 'audio/mixed.mp3',
      language: 'id',
      durationSec: 200,
    });
    expect(reused.language).toBe('id');
    expect(mocks.startTranscribeJob).toHaveBeenCalledTimes(1);
  });

  it('re-transcribes when the model/compute identity changes', async () => {
    await transcribeWithProgress({
      mediaId: 55,
      relativeFilePath: 'audio/song2.mp3',
      language: 'id',
      durationSec: 200,
    });
    expect(mocks.startTranscribeJob).toHaveBeenCalledTimes(1);

    // A different compute type invalidates the cache (key includes it).
    mocks.getWhisperInfo.mockResolvedValue({ model: 'base', computeType: 'int8', wordTimestamps: true });
    await transcribeWithProgress({
      mediaId: 55,
      relativeFilePath: 'audio/song2.mp3',
      language: 'id',
      durationSec: 200,
    });
    expect(mocks.startTranscribeJob).toHaveBeenCalledTimes(2);
  });

  it('reports a real progress callback from the ai-service job', async () => {
    const progress: number[] = [];
    let calls = 0;
    mocks.getTranscribeJob.mockImplementation(async () => {
      calls += 1;
      if (calls === 1) {
        return { job_id: 'job-1', status: 'running', stage: 'Mentranskripsi', progress: 40, eta_seconds: 12 };
      }
      return { job_id: 'job-1', status: 'done', stage: 'Selesai', progress: 100, eta_seconds: 0, result: transcript };
    });

    await transcribeWithProgress({
      mediaId: 99,
      relativeFilePath: 'audio/other.mp3',
      language: 'id',
      durationSec: 200,
      onProgress: (p) => progress.push(p.progress),
    });

    expect(progress.some((p) => p === 40)).toBe(true);
    expect(progress[progress.length - 1]).toBe(100);
  });

  it('cancels the ai-service job when the caller cancels', async () => {
    mocks.getTranscribeJob.mockResolvedValue({
      job_id: 'job-1',
      status: 'running',
      stage: 'Mentranskripsi',
      progress: 10,
      eta_seconds: 30,
    });
    let cancelled = false;
    const promise = transcribeWithProgress({
      mediaId: 5,
      relativeFilePath: 'audio/cancel.mp3',
      language: 'id',
      durationSec: 200,
      isCancelled: () => cancelled,
    });
    // Cancel after the first poll tick.
    setTimeout(() => {
      cancelled = true;
    }, 10);

    await expect(promise).rejects.toBeInstanceOf(TranscriptionCancelledError);
    expect(mocks.cancelTranscribeJob).toHaveBeenCalled();
  });

  it('times out long before a fixed 5 minutes only when audio is short', async () => {
    // With a 1s duration the min timeout (180s) still applies, so this just
    // verifies the timeout error type is wired; we simulate by shrinking min.
    mockConfig.brollTranscribeTimeoutMinMs = 1;
    mocks.getTranscribeJob.mockResolvedValue({
      job_id: 'job-1',
      status: 'running',
      stage: 'Mentranskripsi',
      progress: 5,
      eta_seconds: 30,
    });
    await expect(
      transcribeWithProgress({
        mediaId: 7,
        relativeFilePath: 'audio/slow.mp3',
        language: 'id',
        durationSec: 0,
      }),
    ).rejects.toBeInstanceOf(TranscriptionTimeoutError);
    expect(mocks.cancelTranscribeJob).toHaveBeenCalled();
    mockConfig.brollTranscribeTimeoutMinMs = 180000;
  });
});
