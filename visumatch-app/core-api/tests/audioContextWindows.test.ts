import { describe, it, expect, beforeEach, vi } from 'vitest';

const mocks = vi.hoisted(() => ({
  analyzeAudioContext: vi.fn(),
  getLlmApiKey: vi.fn(),
  search: vi.fn(),
  transcribe: vi.fn(),
  mediaFindFirst: vi.fn(),
  brollCreate: vi.fn(),
  timelineFindMany: vi.fn(),
  txDeleteMany: vi.fn(),
  txCreate: vi.fn(),
  txUpdate: vi.fn(),
}));

const mockConfig = vi.hoisted(() => ({
  mockAi: false,
  storageRoot: process.cwd(),
  brollAutoMaxReuse: 2,
  brollAutoUseOpenSources: false,
  brollWikimediaEnabled: false,
  brollInternetArchiveEnabled: false,
  brollMaxDownloadBytes: 100 * 1024 * 1024,
  brollMaxDurationSec: 300,
  brollAutoMaxDownloadBytes: 30 * 1024 * 1024,
  brollAutoMaxHeavyDownloads: 0,
  brollAutoDownloadTimeoutMs: 60000,
  brollAutoTotalDownloadTimeoutMs: 180000,
  brollDownloadTimeoutMs: 120000,
  brollTranscribeTimeoutMinMs: 180000,
  brollTranscribeTimeoutFactor: 8,
  transcribeCacheTtlMs: 86400000,
  transcribeEstimateFactor: 0.8,
  audioWindowsMaxCount: 50,
}));

vi.mock('../src/config/env.js', () => ({ config: mockConfig }));
vi.mock('../src/integrations/aiClient.js', () => ({
  aiClient: { analyzeAudioContext: mocks.analyzeAudioContext },
}));
vi.mock('../src/services/pipelineService.js', () => ({
  pipelineService: { getLlmApiKey: mocks.getLlmApiKey },
}));
vi.mock('../src/integrations/externalSearchProvider.js', () => ({
  dynamicExternalSearchProvider: { search: mocks.search },
}));
vi.mock('../src/integrations/broll/wikimediaClient.js', () => ({
  wikimediaClient: { name: 'wikimedia', search: async () => [] },
}));
vi.mock('../src/integrations/broll/internetArchiveClient.js', () => ({
  internetArchiveClient: { name: 'internet_archive', search: async () => [] },
}));

const transcriptionErrors = vi.hoisted(() => {
  class TranscriptionCancelledError extends Error {}
  class TranscriptionTimeoutError extends Error {
    timeoutMs = 0;
  }
  return { TranscriptionCancelledError, TranscriptionTimeoutError };
});
vi.mock('../src/services/transcriptionService.js', () => ({
  transcribeWithProgress: mocks.transcribe,
  transcribeWithGovernance: mocks.transcribe,
  TranscriptionCancelledError: transcriptionErrors.TranscriptionCancelledError,
  TranscriptionTimeoutError: transcriptionErrors.TranscriptionTimeoutError,
  peekTranscriptionCache: vi.fn(),
  getTranscriptionEstimate: vi.fn(() => ({ estimated_seconds: 0, factor: 0.8, source: 'config' })),
}));

vi.mock('../src/utils/prisma.js', () => {
  const tx = {
    timeline_EDL: { deleteMany: mocks.txDeleteMany, create: mocks.txCreate },
    projects: { update: mocks.txUpdate },
  };
  return {
    prisma: {
      media_ARoll: { findFirst: mocks.mediaFindFirst },
      timeline_EDL: { findMany: mocks.timelineFindMany },
      external_BRoll: { create: mocks.brollCreate },
      $transaction: vi.fn(async (fn: (client: unknown) => unknown) => fn(tx)),
    },
  };
});

import { audioContextMatcher } from '../src/services/audioContextMatcher.js';

const llmPlan = {
  source: 'llm' as const,
  keyword_source: 'gemini' as const,
  fallback_reason: null,
  overall_mood: 'high energy',
  bpm_estimate: 128,
  segments: [
    {
      start: 0,
      end: 10,
      search_query: 'drift car night street',
      keywords: ['drift car', 'night street'],
      mood: 'high energy',
      reason: 'test plan',
    },
  ],
};

function baseInput() {
  return {
    projectId: 1,
    userId: 3,
    mediaId: 11,
    relativeFilePath: 'aroll/1/song.mp3',
    absoluteFilePath: '/nonexistent/song.mp3',
    manualContextHint: 'Tokyo Drift',
    aspectRatio: '16:9',
    durationHint: 60,
    language: 'id',
    maxClips: 12,
    minClipDuration: 3,
    maxClipDuration: 6,
  } as any;
}

describe('Audio-context matcher uses the edited audio windows', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.mediaFindFirst.mockResolvedValue(null);
    mocks.timelineFindMany.mockResolvedValue([]);
    mocks.brollCreate.mockResolvedValue({ b_roll_id: 1 });
    mocks.txDeleteMany.mockResolvedValue({ count: 0 });
    mocks.txUpdate.mockResolvedValue({});
    mocks.txCreate.mockImplementation(async ({ data }: any) => ({
      edl_id: Math.random(),
      ...data,
      b_roll: { b_roll_id: data.b_roll_id },
      asset: null,
    }));
    mocks.search.mockImplementation(async (query: string) => [
      {
        id: 'clip-1',
        source: 'external',
        provider: 'pixabay',
        title: 'Drift car at night',
        thumbnail_url: 'https://example.com/thumb.jpg',
        preview_url: 'https://example.com/video.mp4',
        duration: 5,
        width: 1920,
        height: 1080,
        tags: query.split(/\s+/),
      },
    ]);
    mocks.getLlmApiKey.mockResolvedValue('test-llm-key');
    mocks.analyzeAudioContext.mockResolvedValue(llmPlan);
    mocks.transcribe.mockResolvedValue({
      duration: 60,
      language: 'id',
      segments: [
        { start: 0, end: 5, text: 'outside line' },
        { start: 12, end: 18, text: 'inside line' },
      ],
    });
  });

  it('filters the transcript to the used windows and places clips on the timeline', async () => {
    const input = baseInput();
    input.audioWindows = [
      { sourceStart: 10, sourceEnd: 20, timelineStart: 100 },
    ];
    input.rangeStart = 100;
    input.rangeEnd = 110;

    const result = await audioContextMatcher.match(input);

    // Only the line inside the used source window feeds the analysis.
    const [payload] = mocks.analyzeAudioContext.mock.calls[0];
    expect(payload.transcript).toBe('inside line');
    expect(payload.duration).toBe(110);
    expect(payload.range_start).toBe(100);
    expect(payload.range_end).toBe(110);

    // Clips are written at timeline positions, not raw source time.
    expect(mocks.txCreate).toHaveBeenCalled();
    for (const call of mocks.txCreate.mock.calls) {
      const data = call[0].data;
      expect(data.start_pos).toBeGreaterThanOrEqual(100);
      expect(data.end_pos).toBeLessThanOrEqual(110);
      expect(data.track_layer).toBe('V1');
    }

    expect(result.analysis.used_audio_duration).toBe(10);
    expect(result.analysis.audio_windows).toEqual([
      { source_start: 10, source_end: 20, timeline_start: 100 },
    ]);
    // The transcript is always the FULL source file (cache stays valid).
    const [transcribeArgs] = mocks.transcribe.mock.calls[0];
    expect(transcribeArgs.relativeFilePath).toBe('aroll/1/song.mp3');
    expect(transcribeArgs.durationSec).toBe(60);
  });

  it('never transcribes a trimmed part again: same source file for different windows', async () => {
    const first = baseInput();
    first.audioWindows = [{ sourceStart: 0, sourceEnd: 20, timelineStart: 0 }];
    first.rangeStart = 0;
    first.rangeEnd = 20;
    await audioContextMatcher.match(first);

    const second = baseInput();
    second.audioWindows = [
      { sourceStart: 5, sourceEnd: 15, timelineStart: 30 },
      { sourceStart: 18, sourceEnd: 20, timelineStart: 60 },
    ];
    second.rangeStart = 30;
    second.rangeEnd = 62;
    await audioContextMatcher.match(second);

    expect(mocks.transcribe).toHaveBeenCalledTimes(2);
    for (const call of mocks.transcribe.mock.calls) {
      // Full source file + full duration for both trim arrangements.
      expect(call[0].relativeFilePath).toBe('aroll/1/song.mp3');
      expect(call[0].durationSec).toBe(60);
      expect(call[0].mediaId).toBe(11);
    }
  });

  it('keeps the old full-file behaviour when no windows are sent', async () => {
    const input = baseInput();
    input.rangeStart = 0;
    input.rangeEnd = 60;

    const result = await audioContextMatcher.match(input);

    const [payload] = mocks.analyzeAudioContext.mock.calls[0];
    expect(payload.transcript).toBe('outside line inside line');
    expect(payload.duration).toBe(60);

    expect(mocks.txCreate).toHaveBeenCalled();
    const firstCreated = mocks.txCreate.mock.calls[0][0].data;
    expect(firstCreated.start_pos).toBe(0);
    expect(result.analysis.audio_windows).toEqual([
      { source_start: 0, source_end: 60, timeline_start: 0 },
    ]);
  });

  it('drops a range that only covers an unused gap', async () => {
    const input = baseInput();
    input.audioWindows = [
      { sourceStart: 0, sourceEnd: 10, timelineStart: 0 },
      { sourceStart: 50, sourceEnd: 60, timelineStart: 100 },
    ];
    input.rangeStart = 40;
    input.rangeEnd = 90;

    await expect(audioContextMatcher.match(input)).rejects.toMatchObject({
      code: 'NO_AUDIO_IN_RANGE',
    });
  });
});
