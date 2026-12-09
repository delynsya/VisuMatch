import { safeMediaUrl } from './externalText'

export const API_BASE_URL =
  import.meta.env.VITE_API_URL || 'http://localhost:3000/api/v1'

export function storageOrigin() {
  return API_BASE_URL.replace(/\/api\/v1\/?$/, '')
}

export function resolveUserClipStreamUrl(clipId) {
  if (!clipId) return null
  const token = localStorage.getItem('token') || ''
  return `${API_BASE_URL}/user-clips/${clipId}/stream?token=${encodeURIComponent(token)}`
}

export function resolveUserClipThumbnailUrl(clipId) {
  if (!clipId) return null
  const token = localStorage.getItem('token') || ''
  return `${API_BASE_URL}/user-clips/${clipId}/thumbnail?token=${encodeURIComponent(token)}`
}

// Short-lived signed stream URLs for locally downloaded B-Roll clips.
// The token is fetched with the normal Authorization header and cached until
// shortly before it expires; <video> only needs the resulting URL.
const brollStreamCache = new Map()

export function registerBrollStreamUrl(brollId, url, expiresAt) {
  const id = Number(brollId)
  if (!id || !url) return
  const normalized = String(url).startsWith('/') ? `${storageOrigin()}${url}` : String(url)
  const expiry = Number(expiresAt) || Date.now() + 10 * 60 * 1000
  brollStreamCache.set(id, { url: normalized, expiresAt: expiry })
}

export function getBrollStreamUrl(brollId) {
  const id = Number(brollId)
  if (!id) return null
  const entry = brollStreamCache.get(id)
  if (!entry) return null
  if (entry.expiresAt - 60 * 1000 <= Date.now()) {
    brollStreamCache.delete(id)
    return null
  }
  return entry.url
}

export function needsBrollStreamUrl(brollId) {
  return Boolean(brollId) && !getBrollStreamUrl(brollId)
}

export function isLocalBrollClip(clip) {
  return Boolean(
    clip?.b_roll?.b_roll_id &&
      (clip.b_roll.preview_path || clip.b_roll.storage_path),
  )
}

export function resolveClipPreviewUrl(clip) {
  if (!clip) return null
  if (clip.b_roll?.b_roll_id) {
    const localUrl = getBrollStreamUrl(clip.b_roll.b_roll_id)
    if (localUrl) return safeMediaUrl(localUrl)
  }
  if (clip.b_roll?.source_url) return safeMediaUrl(clip.b_roll.source_url)
  if (clip.user_clip?.clip_id) return safeMediaUrl(resolveUserClipStreamUrl(clip.user_clip.clip_id))
  if (clip.asset?.file_path) {
    return safeMediaUrl(`${storageOrigin()}/storage/${clip.asset.file_path}`)
  }
  return null
}

export function isAudioFileName(name) {
  const ext = String(name || '').toLowerCase()
  return (
    ext.endsWith('.mp3') ||
    ext.endsWith('.wav') ||
    ext.endsWith('.mpeg') ||
    ext.endsWith('.ogg') ||
    ext.endsWith('.m4a') ||
    ext.endsWith('.aac')
  )
}

export function formatBytes(bytes) {
  if (!bytes) return '0 KB'
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(0)} KB`
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`
}

export function formatResolution(res) {
  if (res === '1080p') return '16:9'
  if (res === '720p') return '9:16'
  if (res === '1:1') return '1:1'
  return res || '16:9'
}
