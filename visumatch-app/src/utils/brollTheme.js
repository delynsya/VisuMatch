/**
 * B-roll theme session helpers (pure, no side effects).
 *
 * The global visual theme of a song is remembered per project AND per audio
 * window arrangement, so generating twice on the same audio reuses the same
 * theme (and therefore similar keywords) instead of drifting. The theme is only
 * replaced when the audio arrangement changes or the user explicitly asks for a
 * new theme in the Generate dialog.
 */

export const BROLL_THEME_VERSION = 1

export function normalizeTheme(value) {
  return String(value || '')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, 100)
}

/**
 * Build the session persisted in the editor state. Returns null when there is
 * no theme or no fingerprint to bind it to, so an unusable session is never
 * stored.
 */
export function buildThemeSession({ theme, fingerprint, windows, createdAt } = {}) {
  const normalized = normalizeTheme(theme)
  const key = String(fingerprint || '').trim()
  if (!normalized || !key) return null
  return {
    version: BROLL_THEME_VERSION,
    theme: normalized,
    fingerprint: key,
    windows: Array.isArray(windows)
      ? windows.map((window) => ({
          sourceStart: Number(window?.sourceStart) || 0,
          sourceEnd: Number(window?.sourceEnd) || 0,
          timelineStart: Number(window?.timelineStart) || 0,
        }))
      : [],
    createdAt: Number(createdAt) || Date.now(),
  }
}

/**
 * The theme to reuse for this generate, or '' when a new theme must be
 * generated. Reuse requires the SAME audio fingerprint and that the user did
 * not press "Buat tema baru".
 */
export function reusableTheme(session, fingerprint, { forceNew = false } = {}) {
  if (forceNew) return ''
  if (!session || typeof session !== 'object') return ''
  const theme = normalizeTheme(session.theme)
  if (!theme) return ''
  const key = String(fingerprint || '').trim()
  if (!key || String(session.fingerprint || '') !== key) return ''
  return theme
}

/** Jaccard similarity of two themes' non-stopword tokens (0..1). */
export function themeSimilarity(a, b) {
  const tokenize = (value) =>
    new Set(
      normalizeTheme(value)
        .toLowerCase()
        .split(/[^a-z0-9]+/)
        .filter((token) => token.length >= 3),
    )
  const left = tokenize(a)
  const right = tokenize(b)
  const union = new Set([...left, ...right])
  if (union.size === 0) return 1
  let intersection = 0
  for (const token of left) if (right.has(token)) intersection += 1
  return Math.round((intersection / union.size) * 1000) / 1000
}
