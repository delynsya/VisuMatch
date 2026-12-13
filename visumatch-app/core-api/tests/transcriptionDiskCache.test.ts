import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import os from 'os';
import path from 'path';
import fsp from 'fs/promises';

const mocks = vi.hoisted(() => ({
  startTranscribeJob: vi.fn(),
  getTranscribeJob: vi.fn(),
  cancelTranscribeJob: vi.fn(),
  getWhisperInfo: vi.fn(),
  transcribe: vi.fn(),
}));

const mockConfig = vi.hoisted(() => ({
  mockAi: false,
  brollTranscribeTimeoutMinMs: 180000,
  brollTranscribeTimeoutFactor: 8,
  transcribeCacheTtlMs: 86400000,
  transcribeEstimateFactor: 0.8,
  storageRoot: '',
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
  clearTranscriptionCache,
  peekTranscriptionCache,
  removeTranscriptionCacheForProject,
  resetTranscriptionEstimate,
  transcribeWithProgress,
  getTranscriptionEstimate,
} from '../src/services/transcriptionService.js';

const transcript = {
  duration: 40,
  language: 'id',
  segments: [{ start: 0, end: 5, text: 'lirik contoh' }],
};

describe('Transcription disk cache', () => {
  let tempRoot: string;
  let audioRelPath: string;

  beforeEach(async () => {
    tempRoot = await fsp.mkdtemp(path.join(os.tmpdir(), 'visumatch-transcribe-'));
    mockConfig.storageRoot = tempRoot;
    audioRelPath = 'aroll/9/song.mp3';
    const absPath = path.join(tempRoot, audioRelPath);
    await fsp.mkdir(path.dirname(absPath), { recursive: true });
    await fsp.writeFile(absPath, Buffer.from('synthetic-audio-bytes'));

    clearTranscriptionCache();
    resetTranscriptionEstimate();
    vi.clearAllMocks();
    mockConfig.transcribeCacheTtlMs = 86400000;
    mocks.getWhisperInfo.mockResolvedValue({
      model: 'medium',
      computeType: 'int8',
      wordTimestamps: true,
    });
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

  afterEach(async () => {
    await fsp.rm(tempRoot, { recursive: true, force: true });
  });

  const params = () => ({
    mediaId: 11,
    relativeFilePath: audioRelPath,
    language: 'id',
    durationSec: 40,
    userId: 3,
    projectId: 9,
  });

  it('persists the transcript under storage, scoped by user and project', async () => {
    await transcribeWithProgress(params());
    expect(mocks.startTranscribeJob).toHaveBeenCalledTimes(1);

    const userDir = path.join(tempRoot, 'transcription-cache', '3', '9');
    const files = await fsp.readdir(userDir);
    expect(files.length).toBeGreaterThan(0);

    // Content is stored (lyrics) but never needs a readable filename.
    const raw = await fsp.readFile(path.join(userDir, files[0]), 'utf8');
    expect(raw).toContain('lirik contoh');
  });

  it('reuses the disk cache after the in-memory cache is cleared', async () => {
    await transcribeWithProgress(params());
    expect(mocks.startTranscribeJob).toHaveBeenCalledTimes(1);

    // Simulate a process restart: memory is empty but disk remains.
    clearTranscriptionCache();
    const again = await transcribeWithProgress(params());
    expect(again.segments[0].text).toBe('lirik contoh');
    expect(mocks.startTranscribeJob).toHaveBeenCalledTimes(1);
  });

  it('never lets another user read the cached transcript', async () => {
    await transcribeWithProgress(params());
    clearTranscriptionCache();

    await transcribeWithProgress({ ...params(), userId: 4 });
    // Different user -> separate entry -> a fresh job is started.
    expect(mocks.startTranscribeJob).toHaveBeenCalledTimes(2);
  });

  it('reports a cached transcript without starting a job', async () => {
    const before = await peekTranscriptionCache(params());
    expect(before.cached).toBe(false);

    await transcribeWithProgress(params());
    clearTranscriptionCache();

    const after = await peekTranscriptionCache(params());
    expect(after.cached).toBe(true);
    expect(mocks.startTranscribeJob).toHaveBeenCalledTimes(1);
  });

  it('removes cached transcripts when the project is deleted', async () => {
    await transcribeWithProgress(params());
    const userDir = path.join(tempRoot, 'transcription-cache', '3', '9');
    await expect(fsp.access(userDir)).resolves.toBeUndefined();

    await removeTranscriptionCacheForProject(3, 9);
    await expect(fsp.access(userDir)).rejects.toThrow();
  });

  it('estimates transcription time from the measured last job', async () => {
    const initial = getTranscriptionEstimate(100);
    expect(initial.source).toBe('config');
    expect(initial.factor).toBe(0.8);

    await transcribeWithProgress(params());

    const measured = getTranscriptionEstimate(100);
    expect(measured.source).toBe('measured');
    expect(measured.factor).toBeGreaterThan(0);
  });
});
