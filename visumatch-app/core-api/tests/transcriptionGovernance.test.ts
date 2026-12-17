import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';

const mocks = vi.hoisted(() => ({
  startTranscribeJob: vi.fn(),
  getTranscribeJob: vi.fn(),
  cancelTranscribeJob: vi.fn(),
  getWhisperInfo: vi.fn(),
  transcribe: vi.fn(),
}));

const mockConfig = vi.hoisted(() => ({
  mockAi: false,
  sttProvider: 'local',
  heavyQueueMaxLength: 5,
  brollTranscribeTimeoutMinMs: 180000,
  brollTranscribeTimeoutFactor: 8,
  transcribeEstimateFactor: 0.8,
  transcribeCacheTtlMs: 86400000,
  storageRoot: process.cwd(),
}));

vi.mock('../src/config/env.js', () => ({ config: mockConfig }));
vi.mock('../src/integrations/aiClient.js', () => ({
  aiClient: {
    startTranscribeJob: mocks.startTranscribeJob,
    getTranscribeJob: mocks.getTranscribeJob,
    cancelTranscribeJob: mocks.cancelTranscribeJob,
    getWhisperInfo: mocks.getWhisperInfo,
    transcribe: mocks.transcribe,
  },
}));

import {
  transcribeWithGovernance,
  clearTranscriptionCache,
  TranscriptionCancelledError,
} from '../src/services/transcriptionService.js';
import {
  getHeavyQueueInfo,
  getHeavyQueueStats,
  cancelHeavyJob,
  resetHeavyQueueForTests,
} from '../src/services/heavyQueue.js';

function tick(ms = 30): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

describe('Transcription heavy-work governance', () => {
  beforeEach(() => {
    clearTranscriptionCache();
    resetHeavyQueueForTests();
    vi.clearAllMocks();
    mockConfig.mockAi = false;
    mockConfig.sttProvider = 'local';
    mocks.getWhisperInfo.mockResolvedValue({
      model: 'base',
      computeType: 'int8',
      wordTimestamps: true,
    });
    mocks.startTranscribeJob.mockResolvedValue('job-1');
    mocks.cancelTranscribeJob.mockResolvedValue(undefined);
    mocks.getTranscribeJob.mockResolvedValue({
      job_id: 'job-1',
      status: 'running',
      stage: 'Mentranskripsi',
      progress: 10,
      eta_seconds: 30,
    });
  });

  afterEach(() => {
    resetHeavyQueueForTests();
  });

  it('local STT takes the global heavy lock and releases it when cancelled', async () => {
    const promise = transcribeWithGovernance({
      mediaId: 101,
      relativeFilePath: 'audio/local-only.mp3',
      language: 'id',
      durationSec: 10,
      queueId: 'local-only',
    });

    await tick();
    expect(getHeavyQueueInfo('subtitle:local-only').state).toBe('running');
    expect(getHeavyQueueStats().running).toBe(1);

    expect(cancelHeavyJob('subtitle:local-only')).toBe(true);
    await expect(promise).rejects.toBeInstanceOf(TranscriptionCancelledError);
    await tick();
    expect(getHeavyQueueStats().running).toBe(0);
  });

  it('hosted STT does not take the global heavy lock', async () => {
    mockConfig.sttProvider = 'hosted';
    let cancelled = false;

    const promise = transcribeWithGovernance({
      mediaId: 202,
      relativeFilePath: 'audio/hosted.mp3',
      language: 'id',
      durationSec: 10,
      queueId: 'hosted-job',
      isCancelled: () => cancelled,
    });

    await tick();
    expect(getHeavyQueueStats().running).toBe(0);
    expect(getHeavyQueueStats().waiting).toBe(0);
    expect(getHeavyQueueInfo('subtitle:hosted-job').state).toBe('not_found');

    cancelled = true;
    await expect(promise).rejects.toBeInstanceOf(TranscriptionCancelledError);
  });
});