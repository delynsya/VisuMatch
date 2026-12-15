// Client-side mirror of the backend relevance helpers, used only to explain a
// clip in the UI ("Cocok karena", direct vs "tema terdekat"). It does not
// affect selection, which always happens on the server.

const STOPWORDS = new Set([
  'a', 'an', 'and', 'are', 'as', 'at', 'be', 'by', 'for', 'from', 'in', 'into',
  'is', 'it', 'of', 'on', 'or', 'the', 'to', 'with', 'close', 'up', 'shot',
  'video', 'footage', 'clip', 'stock', 'cinematic', 'b', 'roll', 'b-roll',
  'yang', 'dan', 'di', 'ke', 'dari', 'untuk', 'dengan', 'pada', 'adalah',
])

const GENERIC_TOKENS = new Set([
  'playing', 'play', 'screen', 'computer', 'digital', 'background', 'video',
  'footage', 'clip', 'shot', 'cinematic', 'motion', 'animation', 'abstract',
  'technology', 'entertainment', 'hobby', 'indoors', 'outdoor', 'fun', 'light',
  'lights', 'color', 'colorful', 'blur', 'bokeh', 'slow', 'modern', 'concept',
  'design', 'style', 'template', 'wallpaper', 'beautiful', 'hd', '4k', 'scene',
  'sequence', 'wide', 'aerial', 'angle', 'view', 'hour', 'golden', 'blue',
  'backlit', 'candid', 'woman', 'women', 'man', 'men', 'girl', 'boy', 'guy',
  'person', 'people', 'crowd', 'street', 'city', 'night', 'day', 'life',
  'morning', 'evening', 'afternoon', 'dusk', 'dawn', 'twilight', 'midnight',
  'noon', 'today', 'tonight', 'yesterday',
])

// Verbs/adverbs that describe the action rather than the subject. Mirrors the
// backend so the UI level always agrees with the selection rule.
const ACTION_TOKENS = new Set([
  'holding', 'walking', 'looking', 'opening', 'laughing', 'hugging', 'dancing',
  'driving', 'playing', 'running', 'sitting', 'standing', 'smiling', 'packing',
  'scolding', 'waiting', 'talking', 'eating', 'drinking', 'riding', 'flying',
  'swimming', 'jumping', 'working', 'typing', 'reading', 'singing', 'alone',
])

const MIN_ACCEPT_SCORE = 0.6
const MIN_SUBJECT_CORE_MATCHES = 2

const SUBJECT_FILLER_TOKENS = new Set([
  'young', 'old', 'little', 'big', 'small', 'tall', 'short', 'cute', 'funny',
  'beautiful', 'pretty', 'happy', 'sad', 'angry', 'jealous', 'playful',
  'playfully', 'calm', 'quiet', 'loud', 'bright', 'dark', 'warm', 'cold',
  'red', 'green', 'white', 'black', 'yellow', 'pink', 'purple', 'orange',
  'random', 'slowly', 'quickly', 'gently', 'softly', 'warm', 'soft', 'cozy',
  'moody', 'cinematic', 'dramatic',
])

const GAMEPLAY_SIGNALS = new Set([
  'game', 'gaming', 'gamer', 'gameplay', 'videogame', 'games',
  'voxel', 'pixel', 'block', 'blocks', 'sandbox', 'esports', 'esport',
])

const GAME_NAMES = [
  'minecraft', 'fortnite', 'roblox', 'among us', 'grand theft auto', 'gta',
  'valorant', 'league of legends', 'dota', 'pubg', 'call of duty', 'zelda',
  'pokemon', 'mario', 'tetris', 'overwatch', 'apex legends', 'genshin impact',
  'fifa', 'efootball', 'counter-strike', 'counter strike', 'csgo',
  'world of warcraft', 'stardew valley', 'terraria', 'sims', 'animal crossing',
  'rocket league', 'fall guys',
]

// Detect a known game name so the UI can show the "gameplay not in free stock"
// note. Mirrors the backend list.
export function detectGameTopicName(text) {
  const lower = String(text || '').toLowerCase()
  for (const name of GAME_NAMES) {
    if (name.includes(' ')) {
      if (lower.includes(name)) return name
    } else if (new RegExp(`\\b${name}\\b`, 'i').test(lower)) {
      return name
    }
  }
  return null
}

export function tokenizeBrollText(value) {
  return String(value || '')
    .toLowerCase()
    .replace(/[^a-z0-9\s-]/g, ' ')
    .split(/[\s-]+/)
    .map((token) => token.trim())
    .filter((token) => token.length >= 2 && !STOPWORDS.has(token))
}

function tagList(tags) {
  if (Array.isArray(tags)) return tags.filter(Boolean).map(String)
  return String(tags || '')
    .split(',')
    .map((tag) => tag.trim())
    .filter(Boolean)
}

export const MATCH_LEVELS = Object.freeze({
  DIRECT: 'langsung',
  GENERAL: 'umum',
  METAPHOR: 'metafora',
  MOOD: 'mood',
})

export const NEAREST_THEME_BADGE = 'tema terdekat'

const GENERIC_WEIGHT = 0.25
const CORE_WEIGHT = 1

/** Weighted coverage of the query tokens, mirroring the backend score. */
function weightedCoverage(keywordTokens, tagTokenSet) {
  let total = 0
  let matched = 0
  for (const token of keywordTokens) {
    const weight = GENERIC_TOKENS.has(token) ? GENERIC_WEIGHT : CORE_WEIGHT
    total += weight
    if (tagTokenSet.has(token)) matched += weight
  }
  return total > 0 ? matched / total : 0
}

function mainSubjectOf(keywordTokens) {
  const core = keywordTokens.filter((token) => !GENERIC_TOKENS.has(token))
  const subject = core.find(
    (token) => !ACTION_TOKENS.has(token) && !SUBJECT_FILLER_TOKENS.has(token),
  )
  return subject || ''
}

/**
 * Explain why a clip was chosen for a keyword.
 *
 * `matchLevel` is derived from the stored keyword/tags (the backend does not
 * persist the candidate tier), using the same rule as the server: a direct
 * match needs the main subject in the tags AND either a score >= 0.6 or two
 * core-token matches. Generic words (woman, street, night, ...) never satisfy
 * the subject requirement.
 *
 * Returns { matchType, matchLevel, matchedTags, keyword, mainSubject, subjectPresent }.
 */
export function describeBrollMatch(keyword, tags, title = '') {
  const keywordTokens = tokenizeBrollText(keyword)
  const tagTexts = [...tagList(tags), title].filter(Boolean)
  const tagTokenSet = new Set()
  for (const tag of tagTexts) {
    for (const token of tokenizeBrollText(tag)) tagTokenSet.add(token)
  }

  const coreTokens = keywordTokens.filter((token) => !GENERIC_TOKENS.has(token))
  const matchedCore = coreTokens.filter((token) => tagTokenSet.has(token))
  const matchedGeneric = keywordTokens.filter(
    (token) => GENERIC_TOKENS.has(token) && tagTokenSet.has(token),
  )
  const matchedTags = []
  if (matchedCore.length > 0) {
    for (const tag of tagList(tags)) {
      const tokens = tokenizeBrollText(tag)
      if (tokens.some((token) => matchedCore.includes(token))) {
        matchedTags.push(tag)
      }
    }
  }

  const mainSubject = mainSubjectOf(keywordTokens)
  const subjectPresent = Boolean(mainSubject) && tagTokenSet.has(mainSubject)
  const score = weightedCoverage(keywordTokens, tagTokenSet)
  const direct =
    coreTokens.length > 0 &&
    subjectPresent &&
    (score >= MIN_ACCEPT_SCORE || matchedCore.length >= MIN_SUBJECT_CORE_MATCHES)

  let matchLevel
  if (direct) {
    matchLevel = MATCH_LEVELS.DIRECT
  } else {
    const signals = new Set()
    for (const tag of tagTexts) {
      for (const token of tokenizeBrollText(tag)) {
        if (GAMEPLAY_SIGNALS.has(token)) signals.add(token)
      }
    }
    if (signals.size >= 2) matchLevel = MATCH_LEVELS.METAPHOR
    else if (matchedGeneric.length > 0) matchLevel = MATCH_LEVELS.GENERAL
    else matchLevel = MATCH_LEVELS.MOOD
  }

  return {
    matchType: matchLevel === MATCH_LEVELS.DIRECT ? 'langsung' : NEAREST_THEME_BADGE,
    matchLevel,
    matchedTags,
    keyword,
    mainSubject,
    subjectPresent,
    score: Math.round(score * 1000) / 1000,
  }
}

/**
 * The badge text a clip must show when its match is not direct. Returns an
 * empty string only for a direct match, so callers can render `v-if="badge"`.
 */
export function nearestThemeBadge(match) {
  if (!match || match.matchLevel === MATCH_LEVELS.DIRECT) return ''
  return NEAREST_THEME_BADGE
}

/**
 * Single source of truth for the transparency UI (properties panel + tooltip).
 *
 * A clip filled from the song's global theme is stored with
 * `origin === 'auto_theme'`; it is always a nearest-theme clip, even when its
 * own tags happen to match the theme query it was searched with.
 */
export function describeBrollClip(broll) {
  const query = String(broll?.search_query || '').trim()
  const match = describeBrollMatch(query, broll?.tags, broll?.title)
  const fromTheme = String(broll?.origin || '').toLowerCase() === 'auto_theme'
  const level = fromTheme ? MATCH_LEVELS.GENERAL : match.matchLevel
  const badge = fromTheme || level !== MATCH_LEVELS.DIRECT ? NEAREST_THEME_BADGE : ''
  return {
    keywordUtama: query,
    queryDipakai: query,
    level,
    matchType: badge ? NEAREST_THEME_BADGE : 'langsung',
    badge,
    matchedTags: match.matchedTags,
    mainSubject: match.mainSubject,
    fromTheme,
    cocokKarena: match.matchedTags.length ? match.matchedTags.join(', ') : '—',
  }
}
