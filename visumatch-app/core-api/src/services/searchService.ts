import { aiClient } from '../integrations/aiClient.js';
import { ExternalSearchProvider, BRollSearchResult } from '../integrations/pexelsClient.js';
import { dynamicExternalSearchProvider } from '../integrations/externalSearchProvider.js';
import { internalSearchRepository, InternalSearchRepository } from '../repositories/internalSearchRepository.js';
import { buildBroadenedQueries } from './brollRelevance.js';
import { detectCopyrightCharacter } from './characterQuery.js';
import { debugLog } from '../utils/debugLog.js';

export interface SearchOptions {
  query: string;
  source: 'all' | 'external' | 'internal';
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
  results: BRollSearchResult[];
  queryUsed: string;
}

export class SearchService {
  constructor(
    private externalProvider: ExternalSearchProvider = dynamicExternalSearchProvider,
    private internalRepo: InternalSearchRepository = internalSearchRepository
  ) {}

  async searchBroll(options: SearchOptions): Promise<SearchResponse> {
    const { query, source, page, perPage, orientation, language = 'id', llmApiKey } = options;
    const warnings: string[] = [];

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
        message: `Karakter "${character.character}" tidak tersedia di stok video gratis. Coba kata umum seperti '${character.suggestions[0] || 'superhero costume'}'.`,
        suggestions: character.suggestions,
      };
    }

    let externalResults: BRollSearchResult[] = [];
    let internalResults: BRollSearchResult[] = [];
    let externalQueryUsed = query;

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

      // Step 2: Search active external provider (Pexels / Pixabay)
      let results = await this.externalProvider.search(queryEn, page, perPage, orientation);
      let queryUsed = queryEn;

      // Step 3: If the exact phrase yields nothing, broaden while keeping the
      // subject (e.g. "man walking downtown" -> "man walking" -> "man").
      if (results.length === 0) {
        for (const candidate of buildBroadenedQueries(queryEn)) {
          if (candidate.toLowerCase() === queryEn.toLowerCase()) continue;
          results = await this.externalProvider.search(candidate, page, perPage, orientation);
          if (results.length > 0) {
            queryUsed = candidate;
            break;
          }
        }
      }

      debugLog('search', 'external search result', {
        queryUsed,
        hits: results.length,
        provider: results[0]?.provider || null,
      });

      return { results, queryUsed };
    };

    const fetchInternal = async (): Promise<BRollSearchResult[]> => {
      return await this.internalRepo.search(query, page, perPage);
    };

    if (source === 'external') {
      try {
        const outcome = await fetchExternal();
        externalResults = outcome.results;
        externalQueryUsed = outcome.queryUsed;
      } catch (err: any) {
        if (err.message === 'EXTERNAL_PROVIDER_NOT_CONFIGURED') {
          warnings.push('EXTERNAL_PROVIDER_NOT_CONFIGURED');
        } else {
          warnings.push(`EXTERNAL_SEARCH_FAILED: ${err.message}`);
        }
        if (err.code || err.statusCode) {
          throw err;
        }
      }
      return this.finalize(query, page, externalResults, warnings, externalQueryUsed);
    }

    if (source === 'internal') {
      try {
        internalResults = await fetchInternal();
      } catch (err: any) {
        warnings.push(`INTERNAL_SEARCH_FAILED: ${err.message}`);
      }
      return this.finalize(query, page, internalResults, warnings, query);
    }

    // source === 'all': parallel execution with Promise.allSettled
    const [extOutcome, intOutcome] = await Promise.allSettled([fetchExternal(), fetchInternal()]);

    if (extOutcome.status === 'fulfilled') {
      externalResults = extOutcome.value.results;
      externalQueryUsed = extOutcome.value.queryUsed;
    } else {
      const reason = extOutcome.reason;
      if (reason?.message === 'EXTERNAL_PROVIDER_NOT_CONFIGURED') {
        warnings.push('EXTERNAL_PROVIDER_NOT_CONFIGURED');
      } else {
        warnings.push(`EXTERNAL_SEARCH_FAILED: ${reason?.message || 'Unknown error'}`);
      }
    }

    if (intOutcome.status === 'fulfilled') {
      internalResults = intOutcome.value;
    } else {
      warnings.push(`INTERNAL_SEARCH_FAILED: ${intOutcome.reason?.message || 'Unknown error'}`);
    }

    // Interleave / combine results
    const combined: BRollSearchResult[] = [];
    const maxLen = Math.max(externalResults.length, internalResults.length);
    for (let i = 0; i < maxLen; i++) {
      if (externalResults[i]) combined.push(externalResults[i]);
      if (internalResults[i]) combined.push(internalResults[i]);
    }

    return this.finalize(
      query,
      page,
      combined.slice(0, perPage),
      warnings,
      externalQueryUsed,
    );
  }

  private finalize(
    query: string,
    page: number,
    results: BRollSearchResult[],
    warnings: string[],
    queryUsed: string,
  ): SearchResponse {
    if (results.length > 0) {
      return { query, page, results, warnings };
    }

    return {
      query,
      page,
      results,
      warnings,
      message: `Tidak ada hasil stok video untuk "${query}". Coba kata kunci yang lebih umum atau bahasa Inggris sederhana.`,
      suggestions: buildBroadenedQueries(queryUsed).slice(0, 4),
    };
  }
}

export const searchService = new SearchService();
