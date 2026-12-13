import { aiClient } from '../integrations/aiClient.js';
import { ExternalSearchProvider, BRollSearchResult } from '../integrations/pexelsClient.js';
import { dynamicExternalSearchProvider } from '../integrations/externalSearchProvider.js';
import { wikimediaClient } from '../integrations/broll/wikimediaClient.js';
import { internetArchiveClient } from '../integrations/broll/internetArchiveClient.js';
import { aggregateBrollSources } from '../integrations/broll/aggregator.js';
import type { BrollProvider, BrollSourceTask, NormalizedBrollClip } from '../integrations/broll/types.js';
import { internalSearchRepository, InternalSearchRepository } from '../repositories/internalSearchRepository.js';
import {
  buildBroadenedQueries,
  isRelevantBrollResult,
  isRelevantToAnyQuery,
} from './brollRelevance.js';
import { getDisambiguation } from './queryDisambiguation.js';
import { detectCopyrightCharacter } from './characterQuery.js';
import { TtlCache } from '../integrations/broll/cache.js';
import { config } from '../config/env.js';
import { debugLog } from '../utils/debugLog.js';

// Pixabay requires responses to be cached for 24 hours. Each SearchService
// instance caches the finished (filtered) page per provider-set/query/page/
// per_page/orientation and the query normalization, so repeated scrolling does
// not re-hit the provider and Gemini/normalizeQuery runs at most once per query.
// The caches are instance-scoped so different provider configurations (e.g.
// tests) never share results.
const PAGE_CACHE_TTL_MS = 24 * 60 * 60 * 1000;

const PIXABAY_MAX_RESULTS = 500;

export type SearchSource =
  | 'all'
  | 'external'
  | 'internal'
  | 'pixabay'
  | 'pexels'
  | 'wikimedia'
  | 'internet_archive';

export interface SearchOptions {
  query: string;
  source: SearchSource;
  page: number;
  perPage: number;
  orientation: string;
  language?: string;
  llmApiKey?: string;
}

export interface SearchResponse {
  query: string;
  page: number;
  perPage: number;
  results: BRollSearchResult[];
  warnings: string[];
  message?: string;
  suggestions?: string[];
  /** Known total for the query, or null when the provider does not expose it. */
  total: number | null;
  /** Whether another page is likely available. */
  hasMore: boolean;
  /** Providers that contributed to this page. */
  sources: string[];
  /** Human-readable notes about provider limits (e.g. Pixabay's 500 cap). */
  limits: string[];
}

interface ExternalSearchOutcome {
  results: NormalizedBrollClip[];
  queryUsed: string;
  warnings: string[];
  total: number | null;
  hasMore: boolean;
  sources: string[];
  limits: string[];
}

interface SourceSelection {
  useStock: boolean;
  stockProvider: 'pixabay' | 'pexels' | null;
  providers: BrollProvider[];
  missing: string[];
}

function isProviderNotConfigured(err: unknown): boolean {
  const message = String((err as any)?.message || '');
  return message === 'EXTERNAL_PROVIDER_NOT_CONFIGURED' || /not configured/i.test(message);
}

export class SearchService {
  private pageCache = new TtlCache<ExternalSearchOutcome>(PAGE_CACHE_TTL_MS, 1000);
  private normalizeCache = new TtlCache<{
    search_query_en: string;
    tokens: string[];
    source: string;
  }>(PAGE_CACHE_TTL_MS, 500);

  constructor(
    private externalProvider: ExternalSearchProvider = dynamicExternalSearchProvider,
    private internalRepo: InternalSearchRepository = internalSearchRepository,
    private extraProviders: BrollProvider[] = [],
  ) {}

  private selectSources(source: SearchSource): SourceSelection {
    const byName = new Map(this.extraProviders.map((provider) => [provider.name, provider]));

    if (source === 'pixabay' || source === 'pexels') {
      return { useStock: true, stockProvider: source, providers: [], missing: [] };
    }

    if (source === 'wikimedia' || source === 'internet_archive') {
      const provider = byName.get(source);
      return {
        useStock: false,
        stockProvider: null,
        providers: provider ? [provider] : [],
        missing: provider ? [] : [source],
      };
    }

    return { useStock: true, stockProvider: null, providers: this.extraProviders, missing: [] };
  }

  /**
   * For provider-specific chips, call the concrete stock client when available
   * (the dynamic provider otherwise prioritizes Pexels and never returns
   * Pixabay results while Pexels has hits).
   */
  private resolveStockClient(
    provider: 'pixabay' | 'pexels' | null,
  ): ExternalSearchProvider | null {
    if (!provider) return null;
    const candidate = this.externalProvider as unknown as Record<string, unknown>;
    const specific = candidate?.[provider];
    if (specific && typeof (specific as ExternalSearchProvider).search === 'function') {
      return specific as ExternalSearchProvider;
    }
    return null;
  }

  private filterStock(
    results: BRollSearchResult[],
    provider: 'pixabay' | 'pexels' | null,
  ): NormalizedBrollClip[] {
    const clips = (results || []) as NormalizedBrollClip[];
    if (!provider) return clips;
    return clips.filter((clip) => clip.provider === provider);
  }

  async searchBroll(options: SearchOptions): Promise<SearchResponse> {
    const { query, source, page, perPage, orientation, language = 'id', llmApiKey } = options;
    const warnings = new Set<string>();

    // Copyrighted characters are not available in free stock libraries. Return
    // an explicit explanation + generic alternatives instead of unrelated clips.
    const character = detectCopyrightCharacter(query);
    if (character.detected) {
      debugLog('search', 'copyright character query blocked', {
        query,
        character: character.character,
        suggestions: character.suggestions,
      });
      return {
        query,
        page,
        perPage,
        results: [],
        warnings: ['COPYRIGHT_CHARACTER_UNAVAILABLE'],
        message: `Tidak ada klip untuk "${query}". Karakter "${character.character}" tidak tersedia di stok video gratis. Coba kata umum seperti '${character.suggestions[0] || 'superhero costume'}'.`,
        suggestions: character.suggestions,
        total: 0,
        hasMore: false,
        sources: [],
        limits: [],
      };
    }

    const selection = this.selectSources(source);
    selection.missing.forEach((name) => warnings.add(`SOURCE_DISABLED:${name}`));

    const fetchExternal = async (): Promise<ExternalSearchOutcome> => {
      // 24h page cache: one entry per provider-set/query/page/per_page/
      // orientation/language. This satisfies Pixabay's caching requirement and
      // keeps infinite scrolling from re-hitting the provider.
      const cacheKey = `${source}|${query.trim().toLowerCase()}|${page}|${perPage}|${orientation}|${language}`;
      const cached = this.pageCache.get(cacheKey);
      if (cached) {
        debugLog('search', 'page cache hit', { cacheKey });
        return cached;
      }

      // Normalize at most once per query (cached across pages), never per page.
      const normalizeKey = `${language}|${query.trim().toLowerCase()}`;
      let normalized = this.normalizeCache.get(normalizeKey);
      if (!normalized) {
        normalized = await aiClient.normalizeQuery(query, language, llmApiKey);
        this.normalizeCache.set(normalizeKey, normalized);
      }
      const queryEn = (normalized.search_query_en || '').trim() || query.trim();

      debugLog('search', 'external search query', {
        original: query,
        normalized: normalized.search_query_en || null,
        source: normalized.source,
        queryEn,
      });

      // Static disambiguation works without any LLM call (important when
      // MOCK_AI=true or Gemini falls back): "game" -> "video game" plus
      // negative terms so cards/poker/casino/chess are rejected.
      const disambiguation = getDisambiguation(query);
      const preferredQuery = disambiguation.normalized.trim();
      const negatives = disambiguation.negatives;

      const candidates = Array.from(
        new Set(
          [queryEn, preferredQuery, ...buildBroadenedQueries(preferredQuery)].filter(Boolean),
        ),
      );
      let results: NormalizedBrollClip[] = [];
      let queryUsed = queryEn;
      let rawCount = 0;
      let stockTotal: number | null = null;
      const sourceWarnings = new Set<string>();
      const limits = new Set<string>();

      for (let index = 0; index < candidates.length; index += 1) {
        const candidate = candidates[index];
        if (index > 0 && page > 1) break;

        const stockClient =
          (selection.stockProvider
            ? this.resolveStockClient(selection.stockProvider)
            : null) ?? this.externalProvider;

        const tasks: BrollSourceTask[] = [];
        if (selection.useStock) {
          tasks.push({
            name: 'stock',
            run: async () => {
              try {
                const metaClient = stockClient as unknown as {
                  searchWithMeta?: (
                    q: string,
                    p: number,
                    pp: number,
                    o: string,
                  ) => Promise<{ results: BRollSearchResult[]; total: number | null; capped?: boolean }>;
                };
                if (typeof metaClient.searchWithMeta === 'function') {
                  const meta = await metaClient.searchWithMeta(candidate, page, perPage, orientation);
                  stockTotal = meta.total ?? null;
                  return this.filterStock(meta.results || [], selection.stockProvider);
                }
                const raw = await stockClient.search(candidate, page, perPage, orientation);
                return this.filterStock(raw, selection.stockProvider);
              } catch (err) {
                // A missing Pexels key must not surface as an error: skip the
                // source quietly and let the other providers answer.
                if (selection.stockProvider === 'pexels' && isProviderNotConfigured(err)) {
                  return [];
                }
                throw err;
              }
            },
          });
        }
        for (const provider of selection.providers) {
          tasks.push({
            name: provider.name,
            run: () => provider.search(candidate, page, perPage, orientation),
          });
        }

        if (tasks.length === 0) break;

        const aggregated = await aggregateBrollSources(tasks);
        aggregated.warnings.forEach((warning) => sourceWarnings.add(warning));

        const relevanceQueries = Array.from(
          new Set([queryEn, query, preferredQuery].map((value) => value.trim()).filter(Boolean)),
        );
        const relevant = aggregated.results.filter((result) =>
          isRelevantToAnyQuery(relevanceQueries, result, { negatives }),
        );

        debugLog('search', 'external search candidate', {
          candidate,
          rawHits: aggregated.results.length,
          relevantHits: relevant.length,
          failedSources: aggregated.failedSources,
        });

        rawCount = Math.max(rawCount, aggregated.results.length);
        if (relevant.length > 0) {
          results = relevant;
          queryUsed = candidate;
          break;
        }
      }

      if (
        selection.stockProvider === 'pixabay' &&
        stockTotal !== null &&
        stockTotal >= PIXABAY_MAX_RESULTS
      ) {
        limits.add(`Pixabay membatasi maksimal ${PIXABAY_MAX_RESULTS} hasil per kueri.`);
      }

      const total = stockTotal;
      const hasMore = total !== null ? page * perPage < total : rawCount >= perPage;
      const sources = Array.from(
        new Set(results.map((result) => String(result.provider || result.source || 'unknown'))),
      );

      const outcome: ExternalSearchOutcome = {
        results,
        queryUsed,
        warnings: Array.from(sourceWarnings),
        total,
        hasMore,
        sources,
        limits: Array.from(limits),
      };
      this.pageCache.set(cacheKey, outcome);

      debugLog('search', 'external search result', {
        queryUsed,
        hits: results.length,
        total,
        hasMore,
        providers: sources,
      });

      return outcome;
    };

    const fetchInternal = async (): Promise<BRollSearchResult[]> => {
      const raw = await this.internalRepo.search(query, page, perPage);
      return raw.filter((result) => isRelevantBrollResult(query, result));
    };

    if (source === 'internal') {
      let internalResults: BRollSearchResult[] = [];
      try {
        internalResults = await fetchInternal();
      } catch (err: any) {
        warnings.add(`INTERNAL_SEARCH_FAILED: ${err.message}`);
      }
      return this.finalize(query, page, perPage, internalResults, Array.from(warnings), {
        hasMore: internalResults.length >= perPage,
        sources: ['internal'],
      });
    }

    if (source !== 'all') {
      try {
        const outcome = await fetchExternal();
        outcome.warnings.forEach((warning) => warnings.add(warning));
        return this.finalize(query, page, perPage, outcome.results, Array.from(warnings), {
          total: outcome.total,
          hasMore: outcome.hasMore,
          sources: outcome.sources,
          limits: outcome.limits,
        });
      } catch (err: any) {
        if (err?.message === 'EXTERNAL_PROVIDER_NOT_CONFIGURED') {
          warnings.add('EXTERNAL_PROVIDER_NOT_CONFIGURED');
        } else {
          warnings.add(`EXTERNAL_SEARCH_FAILED: ${err?.message || 'Unknown error'}`);
        }
        return this.finalize(query, page, perPage, [], Array.from(warnings));
      }
    }

    // source === 'all': parallel execution with Promise.allSettled
    const [extOutcome, intOutcome] = await Promise.allSettled([fetchExternal(), fetchInternal()]);

    let externalResults: NormalizedBrollClip[] = [];
    let internalResults: BRollSearchResult[] = [];
    let extMeta: { total: number | null; hasMore: boolean; sources: string[]; limits: string[] } = {
      total: null,
      hasMore: false,
      sources: [],
      limits: [],
    };

    if (extOutcome.status === 'fulfilled') {
      externalResults = extOutcome.value.results;
      extMeta = {
        total: extOutcome.value.total,
        hasMore: extOutcome.value.hasMore,
        sources: extOutcome.value.sources,
        limits: extOutcome.value.limits,
      };
      extOutcome.value.warnings.forEach((warning) => warnings.add(warning));
    } else {
      const reason = extOutcome.reason;
      if (reason?.message === 'EXTERNAL_PROVIDER_NOT_CONFIGURED') {
        warnings.add('EXTERNAL_PROVIDER_NOT_CONFIGURED');
      } else {
        warnings.add(`EXTERNAL_SEARCH_FAILED: ${reason?.message || 'Unknown error'}`);
      }
    }

    if (intOutcome.status === 'fulfilled') {
      internalResults = intOutcome.value;
    } else {
      warnings.add(`INTERNAL_SEARCH_FAILED: ${intOutcome.reason?.message || 'Unknown error'}`);
    }

    // Interleave / combine results without duplicates.
    const combined: BRollSearchResult[] = [];
    const seen = new Set<string>();
    const pushUnique = (result: BRollSearchResult) => {
      const key = String(result.id || result.preview_url || result.thumbnail_url || '');
      if (!key || seen.has(key)) return;
      seen.add(key);
      combined.push(result);
    };
    const maxLen = Math.max(externalResults.length, internalResults.length);
    for (let i = 0; i < maxLen; i++) {
      if (externalResults[i]) pushUnique(externalResults[i]);
      if (internalResults[i]) pushUnique(internalResults[i]);
    }

    const combinedSources = Array.from(new Set([...extMeta.sources, 'internal']));
    const internalHasMore = internalResults.length >= perPage;
    return this.finalize(query, page, perPage, combined.slice(0, perPage), Array.from(warnings), {
      total: extMeta.total,
      hasMore: extMeta.hasMore || internalHasMore,
      sources: combinedSources,
      limits: extMeta.limits,
    });
  }

  private finalize(
    query: string,
    page: number,
    perPage: number,
    results: BRollSearchResult[],
    warnings: string[],
    meta: { total?: number | null; hasMore?: boolean; sources?: string[]; limits?: string[] } = {},
  ): SearchResponse {
    const response: SearchResponse = {
      query,
      page,
      perPage,
      results,
      warnings,
      total: meta.total ?? null,
      hasMore: meta.hasMore ?? false,
      sources: meta.sources ?? [],
      limits: meta.limits ?? [],
    };
    if (results.length === 0) {
      response.message = `Tidak ada klip untuk "${query}".`;
    }
    return response;
  }
}

function createDefaultBrollProviders(): BrollProvider[] {
  const providers: BrollProvider[] = [];
  if (config.brollWikimediaEnabled) providers.push(wikimediaClient);
  if (config.brollInternetArchiveEnabled) providers.push(internetArchiveClient);
  return providers;
}

export const searchService = new SearchService(
  dynamicExternalSearchProvider,
  internalSearchRepository,
  createDefaultBrollProviders(),
);
