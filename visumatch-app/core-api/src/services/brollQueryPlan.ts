/**
 * Pure helpers for planning which provider query each B-roll segment uses.
 *
 * They are kept free of I/O so the selection policy can be unit-tested with
 * synthetic fixtures (no lyrics, no network, no database).
 */

export type SelectionMode = 'complete' | 'precision';

export interface QueryPlanSegment {
  start: number;
  end: number;
  search_query: string;
  keywords?: string[];
  backup_keywords?: string[];
  mood?: string;
  reason?: string;
}

/** Concrete camera/style qualifiers used only to keep queries distinct. */
export const QUERY_STYLE_QUALIFIERS = [
  'close up',
  'wide shot',
  'aerial view',
  'low angle',
  'golden hour',
  'blue hour',
  'night rain',
  'slow motion',
  'backlit',
  'candid',
];

export function normalizeQueryKey(value: string): string {
  return String(value || '')
    .trim()
    .toLowerCase()
    .replace(/\s+/g, ' ');
}

/**
 * Guarantee no two segments share a provider query, and never reuse a query
 * from a previous generation of the same window. Variants are always at least
 * two words and prefer the segment's own keyword pairs, then a keyword plus a
 * concrete camera/style qualifier, so a replacement stays on theme instead of
 * collapsing to a single broad word ("chair" -> beach chair).
 *
 * Returns how many queries had to change.
 */
export function ensureUniqueQueries<T extends QueryPlanSegment>(
  segments: T[],
  avoidQueries: Iterable<string> = [],
): { segments: T[]; changed: number } {
  const used = new Set<string>();
  for (const query of avoidQueries) {
    const key = normalizeQueryKey(query);
    if (key) used.add(key);
  }

  let changed = 0;
  for (const segment of segments || []) {
    const query = String(segment.search_query || '').trim();
    const key = normalizeQueryKey(query);
    if (key && !used.has(key)) {
      used.add(key);
      continue;
    }

    const keywords = [...(segment.backup_keywords || []), ...(segment.keywords || [])]
      .map((keyword) => String(keyword || '').trim())
      .filter(Boolean);

    const candidates: string[] = [];
    // 1. Pairs of the segment's own SHORT concrete keywords. Long entries are
    //    already full queries (heuristic fallback), so pairing them would
    //    concatenate two sentences.
    const shortKeywords = keywords.filter((keyword) => {
      const words = keyword.split(/\s+/).filter(Boolean).length;
      return words >= 1 && words <= 3;
    });
    for (let i = 0; i < shortKeywords.length; i += 1) {
      for (let j = i + 1; j < shortKeywords.length; j += 1) {
        if (shortKeywords[i] !== shortKeywords[j]) {
          candidates.push(`${shortKeywords[i]} ${shortKeywords[j]}`);
        }
      }
    }
    // 2. The original query + a concrete camera/style qualifier.
    for (const qualifier of QUERY_STYLE_QUALIFIERS) {
      candidates.push(`${query} ${qualifier}`);
    }
    // 3. One keyword + a qualifier.
    for (const keyword of keywords) {
      for (const qualifier of QUERY_STYLE_QUALIFIERS) {
        candidates.push(`${keyword} ${qualifier}`);
      }
    }

    let replacement = '';
    for (const candidate of candidates) {
      const text = candidate.split(/\s+/).join(' ').slice(0, 100);
      if (text.split(' ').filter(Boolean).length < 2) continue;
      const candidateKey = normalizeQueryKey(text);
      if (text && !used.has(candidateKey)) {
        replacement = text;
        break;
      }
    }

    if (!replacement) {
      replacement = `${query} ${QUERY_STYLE_QUALIFIERS[0]}`.split(/\s+/).join(' ').slice(0, 100);
    }

    segment.search_query = replacement;
    used.add(normalizeQueryKey(replacement));
    changed += 1;
  }

  return { segments, changed };
}

/**
 * Pick a theme query that is not already used. The FIRST candidate is the
 * song's global visual theme, so its qualifier variants are tried before any
 * other (title/mood/default) query. This keeps a fallback clip on the global
 * theme even when several segments need one.
 */
export function pickThemeQuery(
  themeCandidates: string[],
  usedQueries: Iterable<string>,
): string {
  const used = new Set<string>();
  for (const query of usedQueries) {
    const key = normalizeQueryKey(query);
    if (key) used.add(key);
  }

  const candidates = themeCandidates
    .map((query) => String(query || '').trim())
    .filter(Boolean);

  if (candidates.length === 0) return 'hands typing laptop close up';

  const [primary, ...rest] = candidates;
  if (!used.has(normalizeQueryKey(primary))) return primary.slice(0, 100);

  for (const qualifier of QUERY_STYLE_QUALIFIERS) {
    const variant = `${primary} ${qualifier}`.slice(0, 100);
    if (!used.has(normalizeQueryKey(variant))) return variant;
  }

  for (const candidate of rest) {
    if (!used.has(normalizeQueryKey(candidate))) return candidate.slice(0, 100);
  }

  return `${primary} ${QUERY_STYLE_QUALIFIERS[0]}`.slice(0, 100);
}

/**
 * Decide what a segment gets when it has no direct match.
 * - precision: leave it empty (the UI explains why).
 * - complete:  use a neutral clip from the global theme and flag it.
 */
export function resolveSegmentOutcome(
  mode: SelectionMode,
  hasDirectCandidate: boolean,
  hasThemeCandidate: boolean,
): 'direct' | 'theme' | 'empty' {
  if (hasDirectCandidate) return 'direct';
  if (mode === 'complete' && hasThemeCandidate) return 'theme';
  return 'empty';
}
