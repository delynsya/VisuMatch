import { describe, it, expect, beforeEach, vi } from 'vitest';

const mocks = vi.hoisted(() => ({
  analyzeAudioContext: vi.fn(),
  getLlmApiKey: vi.fn(),
  search: vi.fn(),
  mediaFindFirst: vi.fn(),
  brollCreate: vi.fn(),
  timelineFindMany: vi.fn(),
  txDeleteMany: vi.fn(),
  txCreate: vi.fn(),
  txUpdate: vi.fn(),
}));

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

const geminiPlan = {
  source: 'llm' as const,
  keyword_source: 'gemini' as const,
  fallback_reason: null,
  overall_mood: 'high energy',
  bpm_estimate: 135,
  segments: [
    {
      start: 0,
      end: 5,
      search_query: 'drift car night street',
      keywords: ['drift car', 'night street'],
      mood: 'high energy',
      reason: 'Racing theme from title',
    },
  ],
};

function baseInput() {
  return {
    projectId: 1,
    manualContextHint: 'Tokyo Drift - balapan malam, energik',
    aspectRatio: '16:9',
    durationHint: 60,
    language: 'id',
    rangeStart: 0,
    rangeEnd: 60,
    maxClips: 1,
    minClipDuration: 3,
    maxClipDuration: 6,
  };
}

describe('Audio-context matcher without an uploaded audio file', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.mediaFindFirst.mockResolvedValue(null);
    mocks.timelineFindMany.mockResolvedValue([]);
    mocks.brollCreate.mockResolvedValue({ b_roll_id: 1 });
    mocks.txDeleteMany.mockResolvedValue({ count: 0 });
    mocks.txUpdate.mockResolvedValue({});
    mocks.txCreate.mockImplementation(async ({ data }: any) => ({
      edl_id: 1,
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
  });

  it('uses Gemini via the configured LLM key when only a title/mood is provided', async () => {
    mocks.getLlmApiKey.mockResolvedValue('test-llm-key');
    mocks.analyzeAudioContext.mockResolvedValue(geminiPlan);

    const result = await audioContextMatcher.match(baseInput());

    expect(mocks.getLlmApiKey).toHaveBeenCalledTimes(1);
    expect(mocks.analyzeAudioContext).toHaveBeenCalledTimes(1);

    const [payload, key] = mocks.analyzeAudioContext.mock.calls[0];
    expect(key).toBe('test-llm-key');
    expect(payload.song_title).toBe('Tokyo Drift - balapan malam, energik');
    expect(payload.context_hint).toBe('Tokyo Drift - balapan malam, energik');
    expect(payload.transcript).toBeNull();

    expect(result.analysis.llm_source).toBe('llm');
    expect(result.analysis.keyword_source).toBe('gemini');
    expect(result.analysis.fallback_reason).toBeNull();
    expect(result.analysis.api_calls?.gemini).toBe(1);
  });

  it('surfaces the fallback source and reason when Gemini is unavailable', async () => {
    mocks.getLlmApiKey.mockResolvedValue(undefined);
    mocks.analyzeAudioContext.mockResolvedValue({
      source: 'fallback',
      keyword_source: 'fallback',
      fallback_reason: 'Header X-LLM-Api-Key tidak ada',
      overall_mood: 'high energy',
      bpm_estimate: 128,
      segments: geminiPlan.segments,
    });

    const result = await audioContextMatcher.match(baseInput());

    expect(result.analysis.llm_source).toBe('fallback');
    expect(result.analysis.keyword_source).toBe('fallback');
    expect(result.analysis.fallback_reason).toBe('Header X-LLM-Api-Key tidak ada');
    expect(result.analysis.api_calls?.gemini).toBe(0);
  });
});
