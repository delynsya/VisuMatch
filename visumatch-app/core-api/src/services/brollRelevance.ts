const STOPWORDS = new Set([
  'a', 'an', 'and', 'are', 'as', 'at', 'be', 'by', 'for', 'from', 'in', 'into',
  'is', 'it', 'of', 'on', 'or', 'the', 'to', 'with', 'close', 'up', 'shot',
  'video', 'footage', 'clip', 'stock', 'cinematic', 'b', 'roll', 'b-roll',
  'yang', 'dan', 'di', 'ke', 'dari', 'untuk', 'dengan', 'pada', 'adalah',
]);

export const MIN_RELEVANCE_SCORE = 0.2;
export const MIN_ACCEPTABLE_SCORE = 0.08;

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
