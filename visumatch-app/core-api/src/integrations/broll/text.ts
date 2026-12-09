const RIGHTS_NOTICE =
  'Lisensi hak cipta tidak menggantikan hak atas citra seseorang atau merek dagang. Periksa tujuan penggunaan.';

const PEOPLE_OR_BRAND_PATTERN =
  /\b(person|people|man|men|woman|women|child|children|kid|boy|girl|crowd|portrait|interview|face|model|actor|actress|singer|musician|politician|president|minister|ceo|founder|athlete|player|brand|logo|trademark|company|corporate|product|advertisement|commercial)\b/i;

export function stripHtml(input: unknown): string {
  return String(input ?? '')
    .replace(/<[^>]*>/g, ' ')
    .replace(/&nbsp;/gi, ' ')
    .replace(/&amp;/gi, '&')
    .replace(/&quot;/gi, '"')
    .replace(/&#0*39;/gi, "'")
    .replace(/&apos;/gi, "'")
    .replace(/&lt;/gi, '<')
    .replace(/&gt;/gi, '>')
    .replace(/\s+/g, ' ')
    .trim();
}

export function cleanUrl(raw: unknown): string {
  const value = String(raw ?? '').trim();
  if (!value) return '';
  try {
    const url = new URL(value);
    for (const key of Array.from(url.searchParams.keys())) {
      if (key.toLowerCase().startsWith('utm_')) url.searchParams.delete(key);
    }
    url.hash = '';
    return url.toString();
  } catch {
    return value;
  }
}

export function clampInt(value: unknown, min: number, max: number, fallback: number): number {
  const parsed = Math.floor(Number(value));
  if (!Number.isFinite(parsed)) return fallback;
  return Math.min(max, Math.max(min, parsed));
}

export function truncate(value: unknown, max: number): string {
  const text = String(value ?? '').trim();
  return text.length > max ? text.slice(0, max).trim() : text;
}

/**
 * Remove search-syntax control characters so user input cannot break the
 * upstream query (MediaWiki/CirrusSearch or Lucene).
 */
export function sanitizeSearchTerm(query: string, max = 100): string {
  return String(query || '')
    .replace(/[+\-&|!(){}[\]^"~*?:\\/]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, max);
}

const TAG_TOKEN_PATTERN = /[a-z0-9\u00c0-\u024f]{2,}/gi;

/**
 * Build a compact tag list from free text. The full text is kept as the first
 * tag so phrase matches still work, followed by individual tokens for the
 * existing relevance scorer.
 */
export function buildTags(...texts: Array<unknown>): string[] {
  const tags: string[] = [];
  const seen = new Set<string>();

  const push = (value: string) => {
    const tag = value.trim();
    if (!tag) return;
    const key = tag.toLowerCase();
    if (seen.has(key)) return;
    seen.add(key);
    tags.push(tag);
  };

  for (const text of texts) {
    const plain = stripHtml(text);
    if (!plain) continue;
    push(truncate(plain, 120));
    for (const token of plain.match(TAG_TOKEN_PATTERN) || []) push(token);
    if (tags.length >= 16) break;
  }

  return tags.slice(0, 16);
}

export function buildRightsNotice(...texts: Array<unknown>): string | null {
  const haystack = texts.map((text) => stripHtml(text)).join(' ');
  return PEOPLE_OR_BRAND_PATTERN.test(haystack) ? RIGHTS_NOTICE : null;
}

export function normalizeArray(value: unknown): string[] {
  if (Array.isArray(value)) {
    return value.map((item) => stripHtml(item)).filter(Boolean);
  }
  const text = stripHtml(value);
  return text ? [text] : [];
}

export function firstString(value: unknown): string {
  const list = normalizeArray(value);
  return list[0] || '';
}
