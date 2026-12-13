/**
 * Deterministic disambiguation for ambiguous stock-search words.
 *
 * Gemini-based query normalization frequently falls back (and is fully disabled
 * when MOCK_AI=true), so the important cases must work without any LLM call.
 * This module maps ambiguous words such as "game" to a concrete intent and a
 * list of negative terms that should be rejected.
 */

export interface DisambiguationResult {
  original: string;
  /** Preferred search phrase, e.g. "game" -> "video game". */
  normalized: string;
  tokens: string[];
  /** Terms that make a result irrelevant (e.g. cards, poker, casino). */
  negatives: string[];
  /** True when the query/topic names a specific video game. */
  isGameTopic: boolean;
  gameName: string | null;
}

// Well-known game names. When a song/topic references one of these we treat it
// as a "game topic": only game-name matches are direct, gameplay/voxel/pixel
// themes are "tema terdekat", and unrelated metaphors are rejected.
const GAME_NAMES = [
  'minecraft',
  'fortnite',
  'roblox',
  'among us',
  'grand theft auto',
  'gta',
  'valorant',
  'league of legends',
  'dota',
  'pubg',
  'call of duty',
  'zelda',
  'pokemon',
  'mario',
  'tetris',
  'overwatch',
  'apex legends',
  'genshin impact',
  'fifa',
  'efootball',
  'counter-strike',
  'counter strike',
  'csgo',
  'world of warcraft',
  'stardew valley',
  'terraria',
  'sims',
  'animal crossing',
  'rocket league',
  'fall guys',
];

// Negative terms used whenever the topic is any kind of "game". These reject
// the classic false positives: playing cards, poker, casino, board games.
const GAME_NEGATIVES = [
  'card',
  'cards',
  'playing cards',
  'poker',
  'casino',
  'dice',
  'die',
  'chess',
  'chessboard',
  'board game',
  'board-game',
  'boardgame',
  'gambling',
  'slot machine',
  'lottery',
  'darts',
  'billiard',
  'billiards',
  'domino',
  'mahjong',
];

interface AmbiguousRule {
  normalized: string;
  negatives: string[];
}

const AMBIGUOUS_RULES: Record<string, AmbiguousRule> = {
  game: { normalized: 'video game', negatives: GAME_NEGATIVES },
  games: { normalized: 'video game', negatives: GAME_NEGATIVES },
  gaming: { normalized: 'video game gaming', negatives: GAME_NEGATIVES },
};

function baseTokens(text: string): string[] {
  return String(text || '')
    .toLowerCase()
    .replace(/[^a-z0-9\s-]/g, ' ')
    .split(/[\s-]+/)
    .map((token) => token.trim())
    .filter(Boolean);
}

export function detectGameTopic(text: string): string | null {
  const lower = String(text || '').toLowerCase();
  for (const name of GAME_NAMES) {
    if (name.includes(' ')) {
      if (lower.includes(name)) return name;
    } else if (new RegExp(`\\b${name}\\b`, 'i').test(lower)) {
      return name;
    }
  }
  return null;
}

export function getDisambiguation(text: string): DisambiguationResult {
  const original = String(text || '').trim();
  const tokens = baseTokens(original);
  const gameName = detectGameTopic(original);

  const negatives = new Set<string>();
  let normalized = original;
  const ambiguousHits: AmbiguousRule[] = [];

  for (const token of tokens) {
    const rule = AMBIGUOUS_RULES[token];
    if (rule) ambiguousHits.push(rule);
  }

  if (ambiguousHits.length > 0) {
    ambiguousHits.forEach((rule) => rule.negatives.forEach((term) => negatives.add(term)));
    // Only rewrite when the ambiguous word is effectively the whole query,
    // otherwise keep the richer phrase the user/LLM provided.
    const meaningful = tokens.filter((token) => !['the', 'a', 'an', 'of'].includes(token));
    if (meaningful.length <= 2) {
      normalized = ambiguousHits[0].normalized;
    }
  }

  if (gameName) {
    GAME_NEGATIVES.forEach((term) => negatives.add(term));
  }

  return {
    original,
    normalized,
    tokens,
    negatives: Array.from(negatives),
    isGameTopic: Boolean(gameName),
    gameName,
  };
}

/**
 * True when the given text contains any negative term as a whole word/phrase.
 * Phrase negatives ("playing cards", "board game") are matched on the joined
 * lowercased text; single words are matched as word boundaries so "card" does
 * not reject "cardboard-free" style words incorrectly.
 */
export function matchesNegativeTerms(text: string, negatives: string[]): boolean {
  if (!negatives || negatives.length === 0) return false;
  const haystack = String(text || '').toLowerCase();
  for (const term of negatives) {
    const needle = String(term || '').toLowerCase().trim();
    if (!needle) continue;
    if (needle.includes(' ') || needle.includes('-')) {
      if (haystack.includes(needle) || haystack.includes(needle.replace(/-/g, ' '))) {
        return true;
      }
      continue;
    }
    if (new RegExp(`\\b${needle}\\b`, 'i').test(haystack)) return true;
  }
  return false;
}
