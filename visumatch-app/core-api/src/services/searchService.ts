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
import { detectCopyrightCharacter } from './characterQuery.js';
import { config } from '../config/env.js';
import { debugLog } from '../utils/debugLog.js';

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
  results: BRollSearchResult[];
  warnings: string[];
  message?: string;
  suggestions?: string[];
}

interface ExternalSearchOutcome {
  results: NormalizedBrollClip[];
  queryUsed: string;
  warnings: string[];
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
        results: [],
        warnings: ['COPYRIGHT_CHARACTER_UNAVAILABLE'],
        message: `Tidak ada klip untuk "${query}". Karakter "${character.character}" tidak tersedia di stok video gratis. Coba kata umum seperti '${character.suggestions[0] || 'superhero costume'}'.`,
        suggestions: character.suggestions,
      };
    }

    const selection = this.selectSources(source);
    selection.missing.forEach((name) => warnings.add(`SOURCE_DISABLED:${name}`));

    const fetchExternal = async (): Promise<ExternalSearchOutcome> => {
      // Step 1: Normalize query via ai-service (3s timeout handled gracefully inside aiClient)
      const normalized = await aiClient.normalizeQuery(query, language, llmApiKey);
      const queryEn = (normalized.search_query_en || '').trim() || query.trim();

      debugLog('search', 'external search query', {
        original: query,
        normalized: normalized.search_query_en || null,
        source: normalized.source,
        queryEn,
      });

      // Step 2: Search every configured legal source in isolation. Candidates
      // are scored against the normalized original query so a broad match
      // cannot smuggle in unrelated clips.
      const candidates = [queryEn, ...buildBroadenedQueries(queryEn)];
      let results: NormalizedBrollClip[] = [];
      let queryUsed = queryEn;
      const sourceWarnings = new Set<string>();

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

        // Score against both the original query and the AI-normalized query.
        // Gemini may translate or expand a common word; accepting either keeps
        // genuine Pixabay hits without relaxing the exact-match rules.
        const relevanceQueries = Array.from(
          new Set([queryEn, query].map((value) => value.trim()).filter(Boolean)),
        );
        const relevant = aggregated.results.filter((result) =>
          isRelevantToAnyQuery(relevanceQueries, result),
        );

        debugLog('search', 'external search candidate', {
          candidate,
          rawHits: aggregated.results.length,
          relevantHits: relevant.length,
          failedSources: aggregated.failedSources,
        });

        if (relevant.length > 0) {
          results = relevant;
          queryUsed = candidate;
          break;
        }
      }

      debugLog('search', 'external search result', {
        queryUsed,
        hits: results.length,
        providers: Array.from(new Set(results.map((result) => result.provider))),
      });

      return { results, queryUsed, warnings: Array.from(sourceWarnings) };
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
      return this.finalize(query, page, internalResults, Array.from(warnings));
    }

    if (source !== 'all') {
      try {
        const outcome = await fetchExternal();
        outcome.warnings.forEach((warning) => warnings.add(warning));
        return this.finalize(query, page, outcome.results, Array.from(warnings));
      } catch (err: any) {
        if (err?.message === 'EXTERNAL_PROVIDER_NOT_CONFIGURED') {
          warnings.add('EXTERNAL_PROVIDER_NOT_CONFIGURED');
        } else {
          warnings.add(`EXTERNAL_SEARCH_FAILED: ${err?.message || 'Unknown error'}`);
        }
        return this.finalize(query, page, [], Array.from(warnings));
      }
    }

    // source === 'all': parallel execution with Promise.allSettled
    const [extOutcome, intOutcome] = await Promise.allSettled([fetchExternal(), fetchInternal()]);

    let externalResults: NormalizedBrollClip[] = [];
    let internalResults: BRollSearchResult[] = [];

    if (extOutcome.status === 'fulfilled') {
      externalResults = extOutcome.value.results;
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

    return this.finalize(
      query,
      page,
      combined.slice(0, perPage),
      Array.from(warnings),
    );
  }

  private finalize(
    query: string,
    page: number,
    results: BRollSearchResult[],
    warnings: string[],
  ): SearchResponse {
    if (results.length > 0) {
      return { query, page, results, warnings };
    }

    return {
      query,
      page,
      results,
      warnings,
      message: `Tidak ada klip untuk "${query}".`,
    };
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
