import { describe, it, expect } from 'vitest';
import {
  isRelevantBrollResult,
  isRelevantToAnyQuery,
  getRelevanceMetrics,
} from '../src/services/brollRelevance.js';
import { searchService } from '../src/services/searchService.js';
import { DynamicExternalSearchProvider } from '../src/integrations/externalSearchProvider.js';
import { ExternalSearchProvider, BRollSearchResult } from '../src/integrations/pexelsClient.js';
import { InternalSearchRepository } from '../src/repositories/internalSearchRepository.js';

describe('B-Roll relevance rules', () => {
  it('rejects a single generic token match for a two-word person name', () => {
    expect(
      isRelevantBrollResult('jackie chan', {
        tags: ['meditation', 'yoga', 'zen', 'chan', 'statue'],
      }),
    ).toBe(false);
  });

  it('accepts a real two-token match', () => {
    expect(
      isRelevantBrollResult('jackie chan', { tags: ['jackie', 'chan', 'movie'] }),
    ).toBe(true);
  });

  it('rejects a partial match when only one of two tokens is present', () => {
    expect(isRelevantBrollResult('city night', { tags: ['city', 'street'] })).toBe(false);
  });

  it('accepts at least two exact tokens in a longer query', () => {
    // B4: the main subject must be concrete; "man" is generic and cannot carry.
    expect(
      isRelevantBrollResult('cyclist walking downtown', {
        tags: ['cyclist', 'walking', 'street'],
      }),
    ).toBe(true);
  });

  it('keeps single-token queries when the token matches exactly', () => {
    expect(isRelevantBrollResult('pantai', { tags: ['pantai', 'beach'] })).toBe(true);
  });

  it('does not treat a partial substring as a match', () => {
    expect(isRelevantBrollResult('jackie', { tags: ['jacket', 'fashion'] })).toBe(false);
  });

  it('exposes coverage metrics for diagnostics', () => {
    const metrics = getRelevanceMetrics('jackie chan', ['chan']);
    expect(metrics.exactMatches).toBe(1);
    expect(metrics.queryTokenCount).toBe(2);
    expect(metrics.coverage).toBe(0.5);
  });

  it('accepts common-word inflections from Pixabay tags', () => {
    expect(isRelevantBrollResult('game', { tags: ['gaming', 'esports'] })).toBe(true);
    expect(isRelevantBrollResult('game', { tags: ['games', 'fun'] })).toBe(true);
    expect(isRelevantBrollResult('game', { tags: ['gamer', 'console'] })).toBe(true);
    expect(isRelevantBrollResult('car', { tags: ['cars'] })).toBe(true);
  });

  it('still rejects unrelated words that only share a prefix', () => {
    expect(isRelevantBrollResult('jackie', { tags: ['jacket', 'fashion'] })).toBe(false);
    expect(isRelevantBrollResult('car', { tags: ['card', 'payment'] })).toBe(false);
  });

  it('accepts a result that matches either the original or normalized query', () => {
    expect(
      isRelevantToAnyQuery(['gaming setup', 'game'], { tags: ['game', 'fun'] }),
    ).toBe(true);
    expect(
      isRelevantToAnyQuery(['gaming setup', 'game'], { tags: ['gaming', 'setup'] }),
    ).toBe(true);
    expect(
      isRelevantToAnyQuery(['jackie chan'], { tags: ['chan', 'meditation'] }),
    ).toBe(false);
  });
});

describe('Stock provider aggregation', () => {
  const makeClip = (id: string, provider: BRollSearchResult['provider']): BRollSearchResult => ({
    id,
    source: 'external',
    provider,
    title: id,
    thumbnail_url: `https://example.com/${id}.jpg`,
    preview_url: `https://example.com/${id}.mp4`,
    duration: 5,
    width: 1920,
    height: 1080,
    tags: [id],
  });

  it('queries every active stock provider instead of stopping at Pexels', async () => {
    const pexels: ExternalSearchProvider = {
      search: async () => [makeClip('pexels_1', 'pexels')],
    };
    const pixabay: ExternalSearchProvider = {
      search: async () => [makeClip('pixabay_1', 'pixabay')],
    };

    const provider = new DynamicExternalSearchProvider(pexels, pixabay, async () => [
      'pexels',
      'pixabay',
    ]);
    const results = await provider.search('game', 1, 8, 'landscape');

    expect(results.map((result) => result.id)).toEqual(['pexels_1', 'pixabay_1']);
  });

  it('keeps Pixabay results when Pexels fails', async () => {
    const pexels: ExternalSearchProvider = {
      search: async () => {
        throw new Error('pexels exploded');
      },
    };
    const pixabay: ExternalSearchProvider = {
      search: async () => [makeClip('pixabay_1', 'pixabay')],
    };

    const provider = new DynamicExternalSearchProvider(pexels, pixabay, async () => [
      'pexels',
      'pixabay',
    ]);
    const results = await provider.search('game', 1, 8, 'landscape');

    expect(results.map((result) => result.id)).toEqual(['pixabay_1']);
  });
});

describe('SearchService honest empty state', () => {
  const junkExternal: ExternalSearchProvider = {
    search: async (): Promise<BRollSearchResult[]> => [
      {
        id: 'ext_junk_1',
        source: 'external',
        provider: 'pixabay',
        title: 'meditation yoga zen',
        thumbnail_url: 'http://img.com/junk',
        preview_url: 'http://video.com/junk',
        duration: 10,
        width: 1920,
        height: 1080,
        tags: ['meditation', 'yoga', 'zen', 'chan'],
      },
    ],
  };

  const emptyInternal: InternalSearchRepository = {
    search: async (): Promise<BRollSearchResult[]> => [],
  };

  it('returns no clips and a clear message for an unrelated person query', async () => {
    const service = new searchService.constructor(junkExternal, emptyInternal);
    const res = await service.searchBroll({
      query: 'jackie chan',
      source: 'all',
      page: 1,
      perPage: 8,
      orientation: 'landscape',
    });

    expect(res.results).toHaveLength(0);
    expect(res.message).toBe('Tidak ada klip untuk "jackie chan".');
  });

  it('does not use a broadened candidate to smuggle unrelated clips', async () => {
    const searchCalls: string[] = [];
    const provider: ExternalSearchProvider = {
      search: async (query: string): Promise<BRollSearchResult[]> => {
        searchCalls.push(query);
        if (query === 'chan') {
          return [
            {
              id: 'ext_chan_1',
              source: 'external',
              provider: 'pixabay',
              title: 'chan drink brew',
              thumbnail_url: 'http://img.com/chan',
              preview_url: 'http://video.com/chan',
              duration: 10,
              width: 1920,
              height: 1080,
              tags: ['chan', 'drink', 'brew'],
            },
          ];
        }
        return [];
      },
    };

    const service = new searchService.constructor(provider, emptyInternal);
    const res = await service.searchBroll({
      query: 'jackie chan',
      source: 'external',
      page: 1,
      perPage: 8,
      orientation: 'landscape',
    });

    expect(searchCalls).toContain('jackie chan');
    expect(searchCalls).toContain('chan');
    expect(res.results).toHaveLength(0);
    expect(res.message).toBe('Tidak ada klip untuk "jackie chan".');
  });
});

describe('SearchService pagination metadata and per-page cache', () => {
  const emptyInternal: InternalSearchRepository = {
    search: async (): Promise<BRollSearchResult[]> => [],
  };

  function gameClip(id: string): BRollSearchResult {
    return {
      id,
      source: 'external',
      provider: 'pixabay',
      title: `game ${id}`,
      thumbnail_url: `http://img.com/${id}`,
      preview_url: `http://video.com/${id}`,
      duration: 10,
      width: 1920,
      height: 1080,
      tags: ['game', 'gaming'],
    };
  }

  it('returns total/hasMore/perPage and caches each page', async () => {
    let calls = 0;
    const pixabayWithMeta = {
      search: async (): Promise<BRollSearchResult[]> => [gameClip('p1')],
      searchWithMeta: async (): Promise<{
        results: BRollSearchResult[];
        total: number;
        capped: boolean;
      }> => {
        calls += 1;
        return { results: [gameClip('p1')], total: 500, capped: true };
      },
    };
    const provider = {
      search: async () => [] as BRollSearchResult[],
      pixabay: pixabayWithMeta,
      pexels: { search: async () => [] as BRollSearchResult[] },
    } as unknown as ExternalSearchProvider;

    const service = new searchService.constructor(provider, emptyInternal, []);
    const options = {
      query: 'game',
      source: 'pixabay' as const,
      page: 1,
      perPage: 24,
      orientation: 'landscape',
    };

    const first = await service.searchBroll(options);
    expect(first.page).toBe(1);
    expect(first.perPage).toBe(24);
    expect(first.total).toBe(500);
    expect(first.hasMore).toBe(true);
    expect(first.sources).toContain('pixabay');
    expect(first.limits.join(' ')).toContain('500');

    // Same page again must be served from cache (provider called once).
    const second = await service.searchBroll(options);
    expect(second.total).toBe(500);
    expect(calls).toBe(1);
  });
});
