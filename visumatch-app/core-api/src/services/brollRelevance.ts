const STOPWORDS = new Set([
  'a', 'an', 'and', 'are', 'as', 'at', 'be', 'by', 'for', 'from', 'in', 'into',
  'is', 'it', 'of', 'on', 'or', 'the', 'to', 'with', 'close', 'up', 'shot',
  'video', 'footage', 'clip', 'stock', 'cinematic', 'b', 'roll', 'b-roll',
  'yang', 'dan', 'di', 'ke', 'dari', 'untuk', 'dengan', 'pada', 'adalah',
]);

export const MIN_RELEVANCE_SCORE = 0.2;
export const MIN_ACCEPTABLE_SCORE = 0.08;

/**
 * Acceptance rules for stock results. A result is only kept when it has a
 * meaningful match with the original query:
 * - the full query phrase appears in the tags/title, or
 * - at least two query tokens match exactly, or
 * - at least 60% of the query tokens match exactly.
 *
 * A single generic token match (e.g. "chan" for "jackie chan") is not enough.
 */
export const MIN_EXACT_TOKEN_MATCHES = 2;
export const MIN_RELEVANCE_COVERAGE = 0.6;

export function tokenize(text: string): string[] {
  return String(text || '')
    .toLowerCase()
    .replace(/[^a-z0-9\u00c0-\u024f\s-]/g, ' ')
    .split(/[\s-]+/)
    .map((token) => token.trim())
    .filter((token) => token.length >= 2 && !STOPWORDS.has(token));
}

function tagTokenSet(tags: string[]): Set<string> {
  const set = new Set<string>();
  for (const tag of tags || []) {
    for (const token of tokenize(tag)) set.add(token);
  }
  return set;
}

/**
 * Common English inflections that stock tags use interchangeably with the
 * query word ("game" -> "games"/"gaming"/"gamer"). Comparing only exact tokens
 * drops genuinely relevant clips for short, common words, so we compare light
 * stem forms instead. It intentionally does not treat arbitrary substrings as
 * matches ("jackie" must not match "jacket").
 */
function tokenForms(token: string): Set<string> {
  const forms = new Set<string>([token]);
  const add = (value: string) => {
    if (value && value.length >= 2) forms.add(value);
  };

  if (token.length > 4 && token.endsWith('ies')) add(`${token.slice(0, -3)}y`);
  if (token.length > 4 && token.endsWith('es')) add(token.slice(0, -2));
  if (token.length > 3 && token.endsWith('s')) add(token.slice(0, -1));

  for (const suffix of ['ing', 'ed', 'er']) {
    if (token.length > suffix.length + 2 && token.endsWith(suffix)) {
      const base = token.slice(0, -suffix.length);
      add(base);
      add(`${base}e`);
      if (/([bdfglmnprt])\1$/.test(base)) add(base.slice(0, -1));
    }
  }

  if (token.length > 4 && token.endsWith('ly')) add(token.slice(0, -2));
  if (token.length >= 5 && token.endsWith('e')) add(token.slice(0, -1));

  return forms;
}

function tagFormSet(tokens: Set<string>): Set<string> {
  const forms = new Set<string>();
  for (const token of tokens) {
    for (const form of tokenForms(token)) forms.add(form);
  }
  return forms;
}

/**
 * Score how well a stock video's tags match the search query.
 * Returns a value between 0 (unrelated) and 1 (strong match).
 */
export function scoreBrollRelevance(query: string, tags: string[]): number {
  const queryTokens = tokenize(query);
  if (queryTokens.length === 0) return 0;

  const tagTokens = tagTokenSet(tags);
  if (tagTokens.size === 0) return 0;

  const normalizedTags = (tags || []).map((tag) => String(tag).toLowerCase());
  let matched = 0;

  for (const token of queryTokens) {
    if (tagTokens.has(token)) {
      matched += 1;
      continue;
    }
    const partial = normalizedTags.some((tag) => tag.includes(token) || token.includes(tag));
    if (partial) matched += 0.6;
  }

  const phrase = queryTokens.join(' ');
  const phraseBonus =
    phrase.length > 3 && normalizedTags.some((tag) => tag.includes(phrase)) ? 0.2 : 0;

  return Math.min(1, matched / queryTokens.length + phraseBonus);
}

export interface RelevanceMetrics {
  queryTokenCount: number;
  exactMatches: number;
  variantMatches: number;
  coverage: number;
  phraseMatch: boolean;
}

export function getRelevanceMetrics(query: string, tags: string[]): RelevanceMetrics {
  const queryTokens = tokenize(query);
  if (queryTokens.length === 0) {
    return {
      queryTokenCount: 0,
      exactMatches: 0,
      variantMatches: 0,
      coverage: 0,
      phraseMatch: false,
    };
  }

  const tagTokens = tagTokenSet(tags);
  const tagForms = tagFormSet(tagTokens);
  const normalizedTags = (tags || []).map((tag) => String(tag).toLowerCase());
  const phrase = queryTokens.join(' ');
  const phraseMatch =
    phrase.length > 3 && normalizedTags.some((tag) => tag.includes(phrase));

  let exactMatches = 0;
  let variantMatches = 0;
  for (const token of queryTokens) {
    if (tagTokens.has(token)) {
      exactMatches += 1;
      continue;
    }
    if (Array.from(tokenForms(token)).some((form) => tagForms.has(form))) {
      variantMatches += 1;
    }
  }

  return {
    queryTokenCount: queryTokens.length,
    exactMatches,
    variantMatches,
    coverage: exactMatches / queryTokens.length,
    phraseMatch,
  };
}

export interface RelevanceTarget {
  tags?: string[];
  title?: string;
}

/**
 * Decide whether a provider result is genuinely related to the query.
 * When a provider does not expose tags (Pexels), the title is used as a
 * fallback so results are never accepted blindly.
 */
export function isRelevantBrollResult(
  query: string,
  result: RelevanceTarget,
  options: { minExactMatches?: number; minCoverage?: number } = {},
): boolean {
  const tags = Array.isArray(result.tags) ? result.tags.filter(Boolean) : [];
  const texts = tags.length > 0 ? tags : [String(result.title || '')];
  const metrics = getRelevanceMetrics(query, texts);

  if (metrics.queryTokenCount === 0) return false;
  if (metrics.phraseMatch) return true;
  if (metrics.queryTokenCount === 1) {
    return metrics.exactMatches >= 1 || metrics.variantMatches >= 1;
  }

  const matched = metrics.exactMatches + metrics.variantMatches;
  const minExact = options.minExactMatches ?? MIN_EXACT_TOKEN_MATCHES;
  const minCoverage = options.minCoverage ?? MIN_RELEVANCE_COVERAGE;
  return matched >= minExact || matched / metrics.queryTokenCount >= minCoverage;
}

/**
 * Accept a result when it is relevant to any of the supplied query variants.
 * The original user query is kept alongside the AI-normalized query so a
 * translation/expansion ("game" -> "gaming setup") cannot discard Pixabay
 * clips that genuinely match the word the user typed.
 */
export function isRelevantToAnyQuery(
  queries: string[],
  result: RelevanceTarget,
  options: { minExactMatches?: number; minCoverage?: number } = {},
): boolean {
  const unique = Array.from(
    new Set((queries || []).map((query) => String(query || '').trim()).filter(Boolean)),
  );
  return unique.some((query) => isRelevantBrollResult(query, result, options));
}

export interface ScoredBrollResult<T> {
  result: T;
  score: number;
}

export function hasUsableTags<T extends { tags?: string[] }>(results: T[]): boolean {
  return (results || []).some(
    (result) => Array.isArray(result.tags) && result.tags.length > 0,
  );
}

export function rankBrollResults<T extends { tags?: string[] }>(
  query: string,
  results: T[],
): Array<ScoredBrollResult<T>> {
  return (results || [])
    .map((result) => ({ result, score: scoreBrollRelevance(query, result.tags || []) }))
    .sort((a, b) => b.score - a.score);
}

export function pickBestBrollResult<T extends { tags?: string[] }>(
  query: string,
  results: T[],
  minScore = MIN_RELEVANCE_SCORE,
): ScoredBrollResult<T> | null {
  const ranked = rankBrollResults(query, results);
  const best = ranked[0];
  if (!best || best.score < minScore) return null;
  return best;
}

/**
 * Progressive fallback: keep the same subject but widen the query.
 * "car drifting smoke" -> "car drifting" -> "car" -> "drifting"
 */
export function buildBroadenedQueries(query: string): string[] {
  const tokens = tokenize(query);
  if (tokens.length <= 1) return [];

  const candidates: string[] = [];
  const seen = new Set<string>();
  const push = (value: string) => {
    const normalized = value.trim().toLowerCase();
    if (!normalized || seen.has(normalized)) return;
    seen.add(normalized);
    candidates.push(value.trim());
  };

  for (let length = tokens.length - 1; length >= 1; length -= 1) {
    push(tokens.slice(0, length).join(' '));
  }
  for (const token of tokens) push(token);

  return candidates;
}
