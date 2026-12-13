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
  'sequence',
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

/**
 * Explain why a clip was chosen for a keyword.
 * Returns { matchType: 'langsung' | 'tema terdekat', matchedTags, keyword }.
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
  const matchedTags = []
  if (matchedCore.length > 0) {
    for (const tag of tagList(tags)) {
      const tokens = tokenizeBrollText(tag)
      if (tokens.some((token) => matchedCore.includes(token))) {
        matchedTags.push(tag)
      }
    }
  }

  if (matchedCore.length > 0) {
    return { matchType: 'langsung', matchedTags, keyword }
  }

  const signals = new Set()
  for (const tag of tagTexts) {
    for (const token of tokenizeBrollText(tag)) {
      if (GAMEPLAY_SIGNALS.has(token)) signals.add(token)
    }
  }
  return {
    matchType: signals.size >= 2 ? 'tema terdekat' : 'tema terdekat',
    matchedTags,
    keyword,
  }
}
