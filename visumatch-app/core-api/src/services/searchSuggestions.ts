import { aiClient } from '../integrations/aiClient.js';
import { prisma } from '../utils/prisma.js';
import { decrypt } from '../utils/crypto.js';
import { debugLog } from '../utils/debugLog.js';

interface CacheEntry {
  keywords: string[];
  expiresAt: number;
}

const CACHE_TTL_MS = 10 * 60 * 1000;
const EMPTY_CACHE_TTL_MS = 60 * 1000;
const MAX_CACHE_ENTRIES = 200;

const cache = new Map<string, CacheEntry>();
const inFlight = new Map<string, Promise<string[]>>();

function cacheKey(query: string): string {
  return String(query || '').trim().toLowerCase().slice(0, 100);
}

function readCache(key: string): string[] | null {
  const entry = cache.get(key);
  if (!entry) return null;
  if (entry.expiresAt <= Date.now()) {
    cache.delete(key);
    return null;
  }
  return entry.keywords;
}

function writeCache(key: string, keywords: string[]): void {
  if (cache.size >= MAX_CACHE_ENTRIES) {
    const oldest = cache.keys().next().value;
    if (oldest) cache.delete(oldest);
  }
  cache.set(key, {
    keywords,
    expiresAt: Date.now() + (keywords.length > 0 ? CACHE_TTL_MS : EMPTY_CACHE_TTL_MS),
  });
}

async function getLlmApiKey(): Promise<string | undefined> {
  const configRow = await prisma.aPI_Configurations.findFirst({
    where: { provider_name: { in: ['gemini', 'openai', 'llm'] }, is_active: true },
    // Always use the newest active row, never a stale/inactive one.
    orderBy: { config_id: 'desc' },
  });

  if (!configRow) {
    console.info('[llm-key] key tidak ditemukan (tidak ada baris API_Configurations aktif)');
    return undefined;
  }

  try {
    const decrypted = decrypt(configRow.api_key).trim();
    if (!decrypted) {
      console.warn(`[llm-key] key gagal didekripsi (config_id=${configRow.config_id}, hasil kosong)`);
      return undefined;
    }
    console.info(`[llm-key] key ditemukan (config_id=${configRow.config_id})`);
    return decrypted;
  } catch {
    console.warn(`[llm-key] key gagal didekripsi (config_id=${configRow.config_id})`);
    return undefined;
  }
}

/**
 * Suggest generic stock-search keywords for a query. Results are cached and
 * concurrent requests for the same query share one Gemini call. Any failure
 * degrades to an empty list so the search request is never blocked or errored.
 */
export async function suggestKeywordsForQuery(query: string): Promise<string[]> {
  const key = cacheKey(query);
  if (!key) return [];

  const cached = readCache(key);
  if (cached) return cached;

  const pending = inFlight.get(key);
  if (pending) return pending;

  const task = (async () => {
    try {
      const llmApiKey = await getLlmApiKey();
      if (!llmApiKey) {
        writeCache(key, []);
        return [];
      }

      const raw = await aiClient.suggestSearchKeywords(query, llmApiKey);
      const seen = new Set<string>();
      const keywords: string[] = [];
      for (const item of raw) {
        const keyword = String(item || '').trim().toLowerCase();
        if (!keyword || seen.has(keyword)) continue;
        seen.add(keyword);
        keywords.push(keyword);
        if (keywords.length >= 6) break;
      }

      writeCache(key, keywords);
      return keywords;
    } catch (err: any) {
      debugLog('search-suggestions', 'suggestion lookup failed', {
        query,
        error: err?.message || 'unknown error',
      });
      writeCache(key, []);
      return [];
    }
  })().finally(() => {
    inFlight.delete(key);
  });

  inFlight.set(key, task);
  return task;
}
