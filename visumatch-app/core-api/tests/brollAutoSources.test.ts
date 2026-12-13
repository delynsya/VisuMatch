import { describe, it, expect, beforeEach, vi } from 'vitest';
import type { BRollSearchResult } from '../src/integrations/pexelsClient.js';

const mocks = vi.hoisted(() => ({
  analyzeAudioContext: vi.fn(),
  getLlmApiKey: vi.fn(),
  search: vi.fn(),
  mediaFindFirst: vi.fn(),
  wikimediaSearch: vi.fn(),
  iaSearch: vi.fn(),
  ensureLocal: vi.fn(),
}));

// Mutable config so individual tests can flip the auto-only flags.
const mockConfig = vi.hoisted(() => ({
  mockAi: false,
  brollAutoMaxReuse: 2,
  brollMaxDownloadBytes: 100 * 1024 * 1024,
  brollMaxDurationSec: 300,
  brollDownloadTimeoutMs: 120000,
  brollWikimediaEnabled: true,
  brollInternetArchiveEnabled: true,
  brollAutoUseOpenSources: true,
  brollAutoMaxDownloadBytes: 30 * 1024 * 1024,
  brollAutoDownloadTimeoutMs: 60000,
  brollAutoTotalDownloadTimeoutMs: 180000,
  brollAutoMaxHeavyDownloads: 4,
  storageRoot: process.cwd(),
  brollTranscribeTimeoutMinMs: 180000,
  brollTranscribeTimeoutFactor: 8,
  transcribeCacheTtlMs: 86400000,
}));

vi.mock('../src/config/env.js', () => ({ config: mockConfig }));
vi.mock('../src/integrations/aiClient.js', () => ({
  aiClient: {
    analyzeAudioContext: mocks.analyzeAudioContext,
    normalizeQuery: async (query: string) => ({
      source: 'fallback',
      search_query_en: query,
      tokens: String(query).split(/\s+/),
    }),
  },
}));
vi.mock('../src/services/pipelineService.js', () => ({
  pipelineService: { getLlmApiKey: mocks.getLlmApiKey },
}));
vi.mock('../src/integrations/externalSearchProvider.js', () => ({
  dynamicExternalSearchProvider: { search: mocks.search },
}));
vi.mock('../src/integrations/broll/wikimediaClient.js', () => ({
  wikimediaClient: {
    name: 'wikimedia',
    search: (...args: unknown[]) => mocks.wikimediaSearch(...args),
  },
}));
vi.mock('../src/integrations/broll/internetArchiveClient.js', () => ({
  internetArchiveClient: {
    name: 'internet_archive',
    search: (...args: unknown[]) => mocks.iaSearch(...args),
  },
}));
vi.mock('../src/services/brollAssetService.js', () => ({
  isLocalBrollProvider: (provider: string) =>
    provider === 'wikimedia' || provider === 'internet_archive',
  ensureLocalBrollClip: (...args: unknown[]) => mocks.ensureLocal(...args),
}));

const store = {
  timeline: [] as any[],
  broll: [] as any[],
  edlId: 1,
  brollId: 1,
};

vi.mock('../src/utils/prisma.js', () => {
  const attach = (row: any) => ({
    ...row,
    b_roll: store.broll.find((b) => b.b_roll_id === row.b_roll_id) || null,
    asset: null,
  });
  const timeline_EDL = {
    findMany: async () => [] as any[],
    deleteMany: async () => ({ count: 0 }),
    create: async ({ data }: any) => {
      const row = { edl_id: store.edlId++, ...data };
      store.timeline.push(row);
      return attach(row);
    },
  };
  const tx = { timeline_EDL, projects: { update: async () => ({}) } };
  return {
    prisma: {
      media_ARoll: { findFirst: mocks.mediaFindFirst },
      timeline_EDL,
      external_BRoll: {
        create: async ({ data }: any) => {
          const row = { b_roll_id: store.brollId++, origin: 'manual', ...data };
          store.broll.push(row);
          return row;
        },
        update: async ({ where, data }: any) => {
          const row = store.broll.find((b) => b.b_roll_id === where.b_roll_id);
          if (row) Object.assign(row, data);
          return row;
        },
      },
      $transaction: async (fn: any) => fn(tx),
    },
  };
});

import { audioContextMatcher } from '../src/services/audioContextMatcher.js';

function clip(id: string, provider: 'pixabay' | 'wikimedia', sizeBytes?: number): BRollSearchResult {
  return {
    id,
    source: 'external',
    provider,
    title: `minecraft ${id}`,
    thumbnail_url: `https://example.com/${id}.jpg`,
    preview_url: `https://example.com/${id}.mp4`,
    duration: 10,
    width: 1920,
    height: 1080,
    tags: ['minecraft', 'gameplay'],
    ...(sizeBytes ? { size_bytes: sizeBytes } : {}),
  } as BRollSearchResult;
}

function plan() {
  return {
    source: 'llm' as const,
    keyword_source: 'gemini' as const,
    fallback_reason: null,
    overall_mood: 'high energy',
    bpm_estimate: 128,
    segments: [
      {
        start: 0,
        end: 10,
        search_query: 'minecraft',
        keywords: ['minecraft'],
        mood: 'high energy',
        reason: 'test',
      },
    ],
  };
}

function input(extra: Record<string, unknown> = {}) {
  return {
    projectId: 1,
    manualContextHint: 'minecraft',
    aspectRatio: '16:9',
    durationHint: 30,
    language: 'id',
    rangeStart: 0,
    rangeEnd: 10,
    maxClips: 1,
    minClipDuration: 3,
    maxClipDuration: 6,
    ...extra,
  };
}

describe('Auto B-Roll: open-source flag and download budgets', () => {
  beforeEach(() => {
    store.timeline = [];
    store.broll = [];
    store.edlId = 1;
    store.brollId = 1;
    vi.clearAllMocks();
    mockConfig.brollAutoUseOpenSources = true;
    mockConfig.brollAutoMaxDownloadBytes = 30 * 1024 * 1024;
    mockConfig.brollAutoMaxHeavyDownloads = 4;
    mockConfig.brollAutoTotalDownloadTimeoutMs = 180000;
    mocks.mediaFindFirst.mockResolvedValue(null);
    mocks.getLlmApiKey.mockResolvedValue('k');
    mocks.analyzeAudioContext.mockResolvedValue(plan());
    mocks.wikimediaSearch.mockResolvedValue([]);
    mocks.iaSearch.mockResolvedValue([]);
    mocks.search.mockResolvedValue([]);
    mocks.ensureLocal.mockImplementation(async (params: any) => {
      const row = {
        b_roll_id: store.brollId++,
        provider: params.provider,
        external_id: params.externalId,
        source_url: `https://example.com/${params.externalId}.mp4`,
        origin: 'manual',
      };
      store.broll.push(row);
      return row;
    });
  });

  it('does not query Wikimedia/IA for auto-generate when the flag is off', async () => {
    mockConfig.brollAutoUseOpenSources = false;
    mocks.search.mockResolvedValue([clip('ext_p1', 'pixabay')]);

    await audioContextMatcher.match(input());

    expect(mocks.wikimediaSearch).not.toHaveBeenCalled();
    expect(mocks.iaSearch).not.toHaveBeenCalled();
    // Stock still used, so the segment is filled.
    expect(store.broll.some((b) => b.provider === 'pixabay')).toBe(true);
  });

  it('uses Wikimedia for auto-generate when the flag is on', async () => {
    mockConfig.brollAutoUseOpenSources = true;
    mocks.search.mockResolvedValue([]);
    mocks.wikimediaSearch.mockResolvedValue([clip('wm_1', 'wikimedia', 5 * 1024 * 1024)]);

    await audioContextMatcher.match(input());

    expect(mocks.wikimediaSearch).toHaveBeenCalled();
    expect(mocks.ensureLocal).toHaveBeenCalled();
  });

  it('does not affect manual search providers (searchService still queries them)', async () => {
    // The flag is an auto-generate-only setting; build a SearchService with a
    // Wikimedia provider and confirm it is still queried.
    mockConfig.brollAutoUseOpenSources = false;
    const { searchService } = await import('../src/services/searchService.js');
    const wmProvider = {
      name: 'wikimedia' as const,
      search: vi.fn(async () => [
        {
          id: 'wm_search_1',
          external_id: 'wm_search_1',
          external_file: 'File:X.webm',
          source: 'external' as const,
          provider: 'wikimedia' as const,
          title: 'Minecraft gameplay',
          thumbnail_url: 'https://example.com/x.jpg',
          preview_url: 'https://upload.wikimedia.org/x.webm',
          duration: 10,
          width: 1920,
          height: 1080,
          tags: ['minecraft', 'gameplay'],
        },
      ]),
    };
    const emptyInternal = { search: async () => [] };
    const service = new (searchService as any).constructor(
      { search: async () => [] },
      emptyInternal,
      [wmProvider],
    );

    const res = await service.searchBroll({
      query: 'minecraft',
      source: 'wikimedia',
      page: 1,
      perPage: 8,
      orientation: 'landscape',
    });

    expect(wmProvider.search).toHaveBeenCalled();
    expect(res.results.length).toBeGreaterThan(0);
  });

  it('filters oversized candidates from metadata before downloading', async () => {
    mockConfig.brollAutoMaxDownloadBytes = 30 * 1024 * 1024;
    mocks.search.mockResolvedValue([]);
    mocks.wikimediaSearch.mockResolvedValue([
      clip('wm_huge', 'wikimedia', 80 * 1024 * 1024),
      clip('wm_ok', 'wikimedia', 5 * 1024 * 1024),
    ]);

    const result = await audioContextMatcher.match(input());

    const attempted = mocks.ensureLocal.mock.calls.map((c: any) => c[0].externalId);
    expect(attempted).not.toContain('wm_huge');
    expect(attempted).toContain('wm_ok');
    // Summary mentions the size reason without leaking URLs/hosts/paths.
    const summary = (result.warnings || []).find((w: string) => w.includes('klip dilewati'));
    expect(summary).toBeTruthy();
    expect(summary).toContain('terlalu besar');
    expect(summary).not.toMatch(/https?:/);
    expect(summary).not.toMatch(/upload\.wikimedia\.org|archive\.org/);
    expect(summary).not.toMatch(/storage|broll\//);
  });

  it('falls back to the next candidate when a download fails or times out', async () => {
    mocks.search.mockResolvedValue([]);
    mocks.wikimediaSearch.mockResolvedValue([
      clip('wm_slow', 'wikimedia', 5 * 1024 * 1024),
      clip('wm_fast', 'wikimedia', 5 * 1024 * 1024),
    ]);
    let calls = 0;
    mocks.ensureLocal.mockImplementation(async (params: any) => {
      calls += 1;
      if (calls === 1) {
        const err: any = new Error('Unduhan klip melewati batas waktu.');
        err.code = 'BROLL_DOWNLOAD_TIMEOUT';
        throw err;
      }
      const row = {
        b_roll_id: store.brollId++,
        provider: params.provider,
        external_id: params.externalId,
        source_url: `https://example.com/${params.externalId}.mp4`,
        origin: 'manual',
      };
      store.broll.push(row);
      return row;
    });

    const result = await audioContextMatcher.match(input());

    const created = store.broll.filter((b) => b.origin === 'auto');
    expect(created).toHaveLength(1);
    // The failed first candidate is dropped; a later candidate is used.
    expect(mocks.ensureLocal.mock.calls.length).toBeGreaterThanOrEqual(2);
    const summary = (result.warnings || []).find((w: string) => w.includes('klip dilewati'));
    expect(summary).toContain('waktu habis');
    expect(summary).not.toMatch(/https?:|upload\.wikimedia|archive\.org|storage/);
  });

  it('bounds the number of heavy downloads per generate', async () => {
    mockConfig.brollAutoMaxHeavyDownloads = 1;
    mockConfig.brollAutoMaxDownloadBytes = 30 * 1024 * 1024;
    // Two segments, each with a heavy candidate that would need downloading.
    mocks.analyzeAudioContext.mockResolvedValue({
      ...plan(),
      segments: [
        { start: 0, end: 5, search_query: 'minecraft', keywords: ['minecraft'], mood: 'x', reason: 'a' },
        { start: 5, end: 10, search_query: 'minecraft', keywords: ['minecraft'], mood: 'x', reason: 'b' },
      ],
    });
    mocks.search.mockResolvedValue([]);
    mocks.wikimediaSearch.mockResolvedValue([
      clip('wm_a', 'wikimedia', 5 * 1024 * 1024),
      clip('wm_b', 'wikimedia', 6 * 1024 * 1024),
    ]);

    await audioContextMatcher.match(input({ maxClips: 2 }));

    // Only one heavy download allowed.
    expect(mocks.ensureLocal.mock.calls.length).toBeLessThanOrEqual(1);
  });
});
